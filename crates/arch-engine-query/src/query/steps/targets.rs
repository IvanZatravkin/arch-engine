use super::super::traverse::unlisted_import;
use super::*;

pub(super) const SPEC: Spec = Spec {
    first: First::Never,
    required: false,
    evidence: Evidence::LinkRole,
};

// @topic query-engine-evaluation
#[derive(Clone, Debug, PartialEq)]
pub struct Args(Edge);

pub(super) fn parse(arg: Argument<'_>) -> Result<Args, QueryError> {
    Edge::parse(arg).map(Args)
}

impl Operation for Args {
    fn policy(&self, family: Option<Family>) -> Policy<'_> {
        let extension_link = self.0.kind.as_deref() == Some("extension-link");
        Policy {
            files_only: false,
            relax: Relax::SameKinds,
            hint: NARROW,
            resolution: match self.0.kind.as_deref() {
                Some(kind) if IMPORTS.contains(&kind) => Resolution::Check,
                Some(_) => Resolution::Other,
                None => Resolution::FromInput,
            },
            providers: if extension_link {
                family.map(|f| vec![f.provider])
            } else {
                None
            },
            scope: if extension_link {
                Scope::ExtensionLink {
                    role: self.0.role.as_deref(),
                }
            } else {
                Scope::Selected
            },
            reverse: false,
            starts_from: match self.0.kind.as_deref() {
                Some(kind) if IMPORTS.contains(&kind) => Some(&["module", "import site"]),
                None | Some("calls" | "jsx") => Some(&["site"]),
                Some(_) => None,
            },
        }
    }

    fn families(&self, input: &[Item<'_>], _eligible: &[String]) -> Vec<String> {
        if !input.is_empty() && input.iter().all(|e| is_import_site(e)) {
            vec!["imports".into()]
        } else {
            self.0.families(&["imports"])
        }
    }

    fn evaluate<'a>(
        &self,
        cx: &Context<'_, 'a>,
        input: Option<&[Item<'a>]>,
    ) -> Result<Outcome<'a>, QueryError> {
        let store = cx.store;
        let kinds = self.0.kinds().unwrap_or_else(|| TARGETS.to_vec());
        let relations = input
            .unwrap_or_default()
            .iter()
            .flat_map(|entity| {
                let mut relations = store.outgoing(&entity.id, &kinds);
                if kinds.contains(&"imports")
                    && entity.kind == "module"
                    && entity.provider == "python"
                {
                    relations.extend(module_edges(store, entity, false));
                }
                if is_import_site(entity) {
                    relations.extend(
                        import_relations_for_sites(store, std::iter::once(entity_of(entity)))
                            .into_iter()
                            .filter(|r| self.0.kind.as_deref().is_none_or(|kind| r.kind == kind)),
                    );
                }
                relations
            })
            .filter(|r| matches_role(r, self.0.role.as_deref()));
        Ok(walk(relations, |r| {
            let id = r.to.as_deref()?;
            store.endpoint(r, id)
        }))
    }

    fn diagnose(&self, check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        if self.0.kind.as_deref() != Some("extension-link") {
            check.symbols();
        }
        let input = check.input().unwrap_or_default();
        // such a path belongs to its module, not to a declaration or a site in it
        let files: HashSet<&str> = (input.iter())
            .filter(|e| self.0.follows_written_paths() && e.kind == "module")
            .map(|e| e.location.file.as_str())
            .collect();
        check.coverage_of_written_paths(Coverage::Direct, None, |file| files.contains(file));
        check.boundary(false, true, None);
        if matches!(self.0.kind.as_deref(), None | Some("calls")) {
            let refused = input
                .iter()
                .filter(|e| check.eligible().contains(&e.provider))
                .flat_map(|e| check.store.outgoing(&e.id, &["calls"]))
                .filter(|r| {
                    is_refused(r)
                        && matches_role(r, self.0.role.as_deref())
                        // Targets keep only the calls made from a site; a module's unread names
                        // are reported by the callers step alone.
                        && check.store.get(&r.from).is_some_and(|from| from.kind == "site")
                })
                .collect();
            check.refused(refused);
        }
        Ok(())
    }

    fn doubt<'a>(&self, store: &Store<'a>, input: Option<&[Item<'a>]>) -> Option<String> {
        match self.0.kind.as_deref() {
            Some("imports") => unlisted_import(store, input, |_| true),
            // Without a kind only the import sites lead to what they import.
            None => {
                let sites = input?.iter().filter(|item| is_import_site(item));
                unlisted_import(store, Some(&sites.cloned().collect::<Vec<_>>()), |_| true)
            }
            Some(_) => None,
        }
    }
}
