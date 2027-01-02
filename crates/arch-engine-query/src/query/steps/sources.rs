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
            resolution: if self.checks_resolution() {
                Resolution::Check
            } else {
                Resolution::Other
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
            reverse: self.checks_resolution(),
            starts_from: match self.0.kind.as_deref() {
                Some(kind) if IMPORTS.contains(&kind) => Some(&["module", "outside package"]),
                Some("calls" | "jsx") => Some(&["declaration", "member"]),
                None => Some(&["declaration", "member", "outside package"]),
                Some(_) => None,
            },
        }
    }

    fn families(&self, input: &[Item<'_>], _eligible: &[String]) -> Vec<String> {
        if !input.is_empty() && input.iter().all(|e| external_package(e)) {
            vec!["imports".into()]
        } else {
            self.0.families(&["heritage", "imports"])
        }
    }

    fn evaluate<'a>(
        &self,
        cx: &Context<'_, 'a>,
        input: Option<&[Item<'a>]>,
    ) -> Result<Outcome<'a>, QueryError> {
        let input = input.unwrap_or_default();
        let kinds = if let Some(kinds) = self.0.kinds() {
            kinds
        } else {
            let mut kinds = TARGETS.to_vec();
            kinds.push("heritage");
            if input.iter().any(|e| external_package(e)) {
                kinds.extend(IMPORTS);
            }
            kinds
        };
        let relations = input
            .iter()
            .flat_map(|entity| cx.store.incoming(&entity.id, &kinds))
            .filter(|r| matches_role(r, self.0.role.as_deref()));
        Ok(walk(relations, |r| cx.store.endpoint(r, &r.from)))
    }

    fn diagnose(&self, check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        if self.0.kind.as_deref() != Some("extension-link") {
            check.symbols();
            check.capture();
        }
        let input = check.input().unwrap_or_default();
        // such a path, in any file, leads to a module and not to a declaration in it
        let follows = self.0.follows_written_paths() && input.iter().any(|e| e.kind == "module");
        check.coverage_of_written_paths(Coverage::Reverse, None, |_| follows);
        if matches!(self.0.kind.as_deref(), None | Some("calls")) && !input.is_empty() {
            let store = check.store;
            let eligible = check.eligible();
            let asked = Asked::new(input);
            let providers: HashSet<&str> = input.iter().map(|e| e.provider.as_str()).collect();
            let refused = store
                .engine()
                .relations(&["calls"])
                .filter(|r| {
                    is_refused(r)
                        && eligible.contains(&r.provider)
                        && providers.contains(r.provider.as_str())
                        && matches_role(r, self.0.role.as_deref())
                        && asked.may_be_reached_by(r)
                })
                .collect();
            check.refused(refused);
            check.trait_reach(input);
        }
        Ok(())
    }
}

impl Args {
    fn checks_resolution(&self) -> bool {
        self.0
            .kind
            .as_deref()
            .is_none_or(|kind| !EXTENSION_RELATIONS.contains(&kind))
    }
}

const EXTENSION_RELATIONS: &[&str] = &["extension-link", "exposes", "entry-module", "style-origin"];
