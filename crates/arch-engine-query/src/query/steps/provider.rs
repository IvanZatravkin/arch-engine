use super::super::traverse::no_such_name;
use super::*;
use arch_engine_types::languages::{Collector, language_by_id};

pub(super) const SPEC: Spec = Spec {
    first: First::Never,
    required: true,
    evidence: Evidence::None,
};

// @topic query-engine-evaluation
#[derive(Clone, Debug, PartialEq)]
pub struct Args(String);

pub(super) fn parse(arg: Argument<'_>) -> Result<Args, QueryError> {
    arg.check(Value::is_string)?;
    Ok(Args(arg.required().as_str().expect("string").into()))
}

impl Operation for Args {
    fn follows(&self) -> Follows {
        Follows::Place
    }

    fn policy(&self, _family: Option<Family>) -> Policy<'_> {
        Policy {
            files_only: true,
            relax: Relax::SameKinds,
            hint: NARROW,
            resolution: Resolution::Preserve,
            providers: None,
            scope: Scope::Selected,
            reverse: false,
            starts_from: None,
        }
    }

    fn families(&self, _input: &[Item<'_>], _eligible: &[String]) -> Vec<String> {
        Vec::new()
    }

    fn evaluate<'a>(
        &self,
        _cx: &Context<'_, 'a>,
        input: Option<&[Item<'a>]>,
    ) -> Result<Outcome<'a>, QueryError> {
        let items = input
            .unwrap_or_default()
            .iter()
            .filter(|e| e.provider == self.0)
            .cloned()
            .collect();
        Ok(Outcome::selection(items, Vec::new()))
    }

    fn diagnose(&self, check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        let provider = self.0.as_str();
        if provider == "typescript" {
            check.preserve_declarations();
        }
        let store = check.store;
        if store.coverage(provider).is_some() {
            check.narrow_to_provider(provider);
        }
        Ok(())
    }

    fn doubt(&self, store: &Store<'_>, _input: Option<&[Item<'_>]>) -> Option<String> {
        let asked = self.0.as_str();
        // A reader or data source that gave nothing here is known, and its name is right.
        let known = matches!(asked, "query" | "repository")
            || language_by_id(asked).is_some_and(|entry| entry.collector != Collector::None)
            || (store.engine().families().iter()).any(|family| family.provider == asked);
        let names = store.engine().providers().iter();
        let names = names.map(|coverage| coverage.provider.clone());
        no_such_name("provider", "Providers", asked, names).filter(|_| !known)
    }
}
