use super::super::traverse::rust_packages_limit;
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

    fn follows(&self) -> Follows {
        Follows::ImportedBy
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
            reverse: true,
            starts_from: Some(match self.0.external {
                Some(true) => &["outside package"],
                _ => &["code"],
            }),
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
        let input = input.unwrap_or_default();
        let mut sources = borrowed(modules_of(store, input.iter().map(entity_of)));
        if self.0.external == Some(true) {
            sources.extend(input.iter().filter(|e| external_package(e)).cloned());
        }
        let relations = sources
            .iter()
            .flat_map(|source| module_edges(store, source, true))
            .filter(|r| import_matches(r, self.0.type_only, self.0.external));
        Ok(walk(relations, |r| import_end(store, r, true)))
    }

    fn diagnose(&self, check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        check.capture();
        check.coverage(Coverage::Reverse, self.0.type_only);
        // a package that only Rust files use is in no selection, which may so be empty
        if self.0.external == Some(true) && !check.store.universe("rust").is_empty() {
            check.record_limit(rust_packages_limit());
        }
        Ok(())
    }
}
