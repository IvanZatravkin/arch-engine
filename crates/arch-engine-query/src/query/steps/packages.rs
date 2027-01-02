use super::super::traverse::{is_named, missing_name_detail};
use super::*;

pub(super) const SPEC: Spec = Spec {
    first: First::Any,
    required: false,
    evidence: Evidence::None,
};

// @topic query-engine-evaluation
#[derive(Clone, Debug, PartialEq)]
pub struct Args {
    glob: Option<String>,
    kind: Option<String>,
    name: Option<String>,
}

pub(super) fn parse(arg: Argument<'_>) -> Result<Args, QueryError> {
    arg.check(|v| {
        Kind::Shape(&[
            ("glob", Kind::Text),
            ("kind", Kind::Text),
            ("name", Kind::Text),
        ])
        .accepts(v)
    })?;
    let glob = arg.text("glob");
    arg.check_patterns(glob.as_deref())?;
    Ok(Args {
        glob,
        kind: arg.text("kind"),
        name: arg.text("name"),
    })
}

impl Operation for Args {
    fn follows(&self) -> Follows {
        Follows::Packages {
            outside: self.kind.as_deref() != Some("crate"),
        }
    }

    fn policy(&self, _family: Option<Family>) -> Policy<'_> {
        Policy {
            files_only: false,
            relax: Relax::Anywhere,
            hint: NARROW,
            resolution: Resolution::Other,
            providers: match self.kind.as_deref() {
                Some("external") => Some(vec!["typescript", "rust"]),
                Some("crate") => Some(vec!["rust"]),
                _ => None,
            },
            scope: Scope::Selected,
            reverse: false,
            starts_from: Some(&[]),
        }
    }

    fn families(&self, _input: &[Item<'_>], _eligible: &[String]) -> Vec<String> {
        scoped("package", self.kind.as_deref())
    }

    fn evaluate<'a>(
        &self,
        cx: &Context<'_, 'a>,
        input: Option<&[Item<'a>]>,
    ) -> Result<Outcome<'a>, QueryError> {
        let store = cx.store;
        let pattern = self.glob.as_deref().map(glob).transpose()?;
        let items = borrowed(held(store, input, "package").into_iter().filter(|package| {
            self.kind
                .as_deref()
                .is_none_or(|kind| package.subkind.as_deref() == Some(kind))
                && self.name.as_deref().is_none_or(|name| {
                    (package.name.as_deref())
                        .is_some_and(|found| is_named(&package.provider, found, name))
                })
                && pattern
                    .as_ref()
                    .is_none_or(|p| p.is_match(&package.location.file))
        }));
        Ok(Outcome::selection(ordered(items), Vec::new()))
    }

    fn diagnose(&self, check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        check.opening();
        if let Some(name) = self.name.as_deref()
            && let Some(detail) = missing_name_detail(check.store, name, self.kind.as_deref())
        {
            let provider = if self.kind.as_deref() == Some("crate") {
                "rust"
            } else {
                "repository"
            };
            check.record_limits([super::super::limits::limit(
                provider,
                "not-collected",
                detail,
            )]);
        }
        Ok(())
    }
}
