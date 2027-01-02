use super::super::traverse::{is_rust_file, rust_packages_limit, unlisted_import};
use super::*;

pub(super) const SPEC: Spec = Spec {
    first: First::Never,
    required: false,
    evidence: Evidence::None,
};

// @topic query-engine-evaluation
#[derive(Clone, Debug, PartialEq)]
pub struct Args(ImportFilter);

pub(super) fn parse(arg: Argument<'_>) -> Result<Args, QueryError> {
    ImportFilter::parse(arg).map(Args)
}

impl Operation for Args {
    fn selects_files(&self) -> bool {
        true
    }

    fn imports_batch_role(&self) -> Option<BatchRole> {
        Some(BatchRole::Imports)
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
        let type_only = self.0.type_only;
        let external = self.0.external;
        let start = modules_of(store, input.unwrap_or_default().iter().map(entity_of));
        let output = ordered(borrowed(reachable(store, &start, type_only, external)));
        let ends: HashSet<&str> = output.iter().map(|e| e.id.as_str()).collect();
        let between = |modules: &[&EngineEntity], external: Option<bool>| {
            modules
                .iter()
                .flat_map(|m| module_edges(store, m, false))
                .filter(|r| import_matches(r, type_only, external))
                .filter(|r| r.to.as_deref().is_some_and(|id| ends.contains(id)))
                .collect::<Vec<_>>()
        };
        let mut modules: Vec<&EngineEntity> = start;
        modules.extend(output.iter().map(entity_of).filter(|e| e.kind == "module"));
        let mut relations = between(&modules, Some(false));
        if external == Some(true) {
            relations.extend(between(&modules, Some(true)));
        }
        Ok(Outcome::selection(output, relations))
    }

    fn diagnose(&self, check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        check.coverage(Coverage::Transitive, self.0.type_only);
        check.boundary(true, false, self.0.type_only);
        let input = check.input().unwrap_or_default();
        if self.0.external == Some(true) && input.iter().any(|e| is_rust_file(e)) {
            check.record_limit(rust_packages_limit());
        }
        Ok(())
    }

    fn doubt<'a>(&self, store: &Store<'a>, input: Option<&[Item<'a>]>) -> Option<String> {
        // An import site stands for its whole file here.
        let start = modules_of(store, input?.iter().map(entity_of));
        let follows = |end: &EngineRelation| import_matches(end, self.0.type_only, Some(true));
        (self.0.external == Some(true))
            .then(|| unlisted_import(store, Some(&borrowed(start)), follows))?
    }
}

fn follow<'a>(
    store: &Store<'a>,
    modules: &[&'a EngineEntity],
    type_only: Option<bool>,
    external: Option<bool>,
) -> Vec<&'a EngineEntity> {
    modules
        .iter()
        .flat_map(|module| {
            module_edges(store, module, false)
                .into_iter()
                .filter(|edge| import_matches(edge, type_only, external))
                .filter_map(|edge| import_end(store, edge, false))
        })
        .collect()
}

fn reachable<'a>(
    store: &Store<'a>,
    start: &[&'a EngineEntity],
    type_only: Option<bool>,
    external: Option<bool>,
) -> Vec<&'a EngineEntity> {
    let mut reached: IndexMap<&str, &EngineEntity> = IndexMap::new();
    let mut frontier = start.to_vec();
    while !frontier.is_empty() {
        frontier = follow(store, &frontier, type_only, Some(false));
        frontier.retain(|module| !reached.contains_key(module.id.as_str()));
        for &module in &frontier {
            reached.insert(&module.id, module);
        }
    }
    let mut modules: Vec<&EngineEntity> = reached.into_values().collect();
    if external == Some(true) {
        let from: Vec<&EngineEntity> = start.iter().chain(&modules).copied().collect();
        modules.extend(follow(store, &from, type_only, Some(true)));
    }
    modules
}
