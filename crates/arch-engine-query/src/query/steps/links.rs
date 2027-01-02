use super::super::traverse::{importing_files, importing_modules, unlisted_import};
use super::super::unresolved;
use super::*;
use serde_json::json;

pub(super) const SPEC: Spec = Spec {
    first: First::Never,
    required: false,
    evidence: Evidence::None,
};

// @topic query-engine-evaluation
#[derive(Clone, Debug, PartialEq)]
pub struct Args {
    /// Also return imports whose target wasn't found, with `resolved: false`. Python imports of
    /// project files are included in either mode; with this option, they get one row per name.
    unresolved: bool,
}

pub(super) fn parse(arg: Argument<'_>) -> Result<Args, QueryError> {
    arg.check(|value| Kind::Shape(&[("unresolved", Kind::Flag)]).accepts(value))?;
    Ok(Args {
        unresolved: arg.flag("unresolved") == Some(true),
    })
}

impl Operation for Args {
    fn follows(&self) -> Follows {
        Follows::Links
    }

    fn needs_project(&self) -> bool {
        true
    }

    fn imports_batch_role(&self) -> Option<BatchRole> {
        Some(BatchRole::Imports)
    }

    fn details_import_gaps(&self) -> bool {
        true
    }

    fn policy(&self, _family: Option<Family>) -> Policy<'_> {
        Policy {
            files_only: false,
            relax: Relax::SameKinds,
            hint: NARROW,
            resolution: Resolution::Check,
            providers: None,
            scope: Scope::Selected,
            reverse: false,
            starts_from: Some(&["code"]),
        }
    }

    fn families(&self, _input: &[Item<'_>], _eligible: &[String]) -> Vec<String> {
        vec!["imports".into()]
    }

    fn evaluate<'a>(
        &self,
        cx: &Context<'_, 'a>,
        input: Option<&[Item<'a>]>,
    ) -> Result<Outcome<'a>, QueryError> {
        let store = cx.store;
        let entities = || input.unwrap_or_default().iter().map(entity_of);
        let modules = importing_modules(store, entities());
        let sites =
            import_relations_for_sites(store, entities().filter(|entity| is_import_site(entity)));
        let relations: Vec<_> = modules
            .iter()
            .flat_map(|module| module_edges(store, module, false))
            .chain(sites)
            .collect();
        let certain = |relation: &EngineRelation| {
            relation.resolved
                && relation
                    .site
                    .as_deref()
                    .is_none_or(|site| store.engine().uncertain_import_site(site).is_none())
        };
        let mut items = Vec::new();
        for relation in relations.iter().filter(|relation| certain(relation)) {
            let names = if self.unresolved {
                unresolved::names(store, relation)
            } else {
                specifier(store, relation).into_iter().collect()
            };
            for name in names {
                items.push(link(store, relation, &name));
            }
        }
        if self.unresolved {
            let uncertain = relations.iter().copied().filter(|r| !certain(r));
            let missing = unresolved::rows(store, &modules, entities(), &relations, uncertain);
            items.extend(missing);
        }
        let items = items.into_iter().map(Cow::Owned).collect();
        let gaps = relations
            .iter()
            .filter_map(|relation| {
                let site = relation
                    .site
                    .as_deref()
                    .and_then(|id| store.engine().uncertain_import_site(id))?;
                site.detailed_only
                    .then(|| super::super::limits::detailed_import_limit(relation, site, false))
                    .flatten()
            })
            .collect();
        let mut outcome = Outcome::selection(ordered(items), relations);
        outcome.limits = gaps;
        Ok(outcome)
    }

    fn diagnose(&self, check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        let files = importing_files(check.store, check.input());
        check.coverage_of_written_paths(Coverage::Direct, None, |file| files.contains(file));
        check.boundary(false, false, None);
        Ok(())
    }

    fn doubt<'a>(&self, store: &Store<'a>, input: Option<&[Item<'a>]>) -> Option<String> {
        unlisted_import(store, input, |_| true)
    }
}

fn specifier(store: &Store<'_>, relation: &EngineRelation) -> Option<String> {
    attr(&relation.attrs, "specifier")
        .and_then(Value::as_str)
        .or(relation.to_text.as_deref())
        .map(str::to_string)
        .or_else(|| {
            (relation.provider == "python" && !is_external(relation))
                .then(|| unresolved::site_name(store, relation))
                .flatten()
        })
}

fn link(store: &Store<'_>, relation: &EngineRelation, specifier: &str) -> EngineEntity {
    let external = is_external(relation);
    let target = (!external)
        .then(|| {
            relation
                .to
                .as_deref()
                .and_then(|id| store.get(id))
                .and_then(|entity| store.module_of(entity))
                .map(|module| module.location.file.clone())
                .or_else(|| {
                    attr(&relation.attrs, "targetFile")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .or_else(|| relation.to_text.clone())
        })
        .flatten();
    let names_only_types = attr(&relation.attrs, "typeOnly") == Some(&Value::Bool(true));
    let type_only = !import_matches(relation, Some(false), Some(external));
    let subkind = attr(&relation.attrs, "importKind")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| Some(relation.kind.clone()));
    let mut attrs = json!({
        "target": target,
        "external": external,
        "typeOnly": type_only,
        "namesOnlyTypes": names_only_types,
    });
    if let Some(route) = attr(&relation.attrs, "inferredFrom") {
        attrs["inferredFrom"] = route.clone();
    }
    EngineEntity {
        id: format!(
            "query:link:v1:{}",
            json!([
                relation.provider.as_str(),
                relation.from.as_str(),
                relation.site.as_deref(),
                &relation.location,
                specifier,
                target.as_deref(),
                external,
                type_only
            ])
        ),
        kind: "link".into(),
        subkind,
        provider: "query".into(),
        name: Some(specifier.to_string()),
        qualified_name: None,
        exported: None,
        location: relation.location.clone(),
        certainty: relation.certainty.clone(),
        text: None,
        attrs: Some(attrs),
    }
}
