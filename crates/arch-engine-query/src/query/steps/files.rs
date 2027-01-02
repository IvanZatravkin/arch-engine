use super::super::traverse::{is_named, missing_name_detail, no_such_name, same_crate};
use super::*;
use arch_engine_types::languages::{COMPILER_PROVIDER, is_compiler_source, is_declaration_file};

pub(super) const SPEC: Spec = Spec {
    first: First::Any,
    required: false,
    evidence: Evidence::None,
};

/// The kinds that readers give to files. A repository may have none of a kind.
const FILE_KINDS: &[&str] = &["example", "production", "source", "test", "wgsl"];

// @topic query-engine-evaluation
#[derive(Clone, Debug, PartialEq)]
pub struct Args {
    globs: Option<Vec<String>>,
    crate_name: Option<String>,
    kind: Option<String>,
    rust_sources: bool,
    literal_path: bool,
}

pub(super) fn parse(arg: Argument<'_>) -> Result<Args, QueryError> {
    arg.check(|value| {
        value.is_string()
            || value
                .as_array()
                .is_some_and(|items| !items.is_empty() && items.iter().all(Value::is_string))
            || Kind::Shape(&[
                ("crate", Kind::Text),
                ("glob", Kind::Text),
                ("kind", Kind::Text),
            ])
            .accepts(value)
    })?;
    let globs = match arg.value {
        Some(Value::String(one)) => Some(vec![one.clone()]),
        Some(Value::Array(many)) => Some(
            many.iter()
                .map(|v| v.as_str().expect("glob").to_string())
                .collect(),
        ),
        _ => arg.text("glob").map(|one| vec![one]),
    };
    arg.check_patterns(globs.iter().flatten().map(String::as_str))?;
    Ok(Args {
        globs,
        crate_name: arg.text("crate"),
        kind: arg.text("kind"),
        rust_sources: false,
        literal_path: arg.value.is_some_and(Value::is_string),
    })
}

impl Operation for Args {
    fn selects_files(&self) -> bool {
        true
    }

    fn follows(&self) -> Follows {
        Follows::Place
    }

    fn select_value_sources(&mut self, query: &ValueQuery) {
        self.rust_sources =
            *query == ValueQuery::RustModules && self.crate_name.is_none() && self.kind.is_none();
    }

    fn rust_module_file(&self) -> Option<&str> {
        if !self.rust_sources || !self.literal_path {
            return None;
        }
        self.globs
            .as_ref()?
            .first()
            .map(String::as_str)
            .filter(|path| exact_rust_path(path))
    }

    fn imports_batch_role(&self) -> Option<BatchRole> {
        (self.crate_name.is_none()
            && self.kind.is_none()
            && self.globs.as_ref().is_some_and(|globs| {
                !globs.is_empty()
                    && globs
                        .iter()
                        .filter(|glob| !glob.starts_with('!'))
                        .all(|glob| script_suffix_glob(glob))
            }))
        .then_some(BatchRole::Files)
    }

    fn policy(&self, _family: Option<Family>) -> Policy<'_> {
        Policy {
            files_only: false,
            relax: Relax::Anywhere,
            hint: "Narrow the glob, or add a kind.",
            resolution: Resolution::Other,
            providers: None,
            scope: Scope::Paths {
                globs: self.globs.as_deref(),
                provider: (self.rust_sources || self.crate_name.is_some()).then_some("rust"),
            },
            reverse: false,
            starts_from: Some(&["code file"]),
        }
    }

    fn families(&self, _input: &[Item<'_>], _eligible: &[String]) -> Vec<String> {
        if self.rust_sources {
            return Vec::new();
        }
        vec![
            if self.crate_name.is_some() {
                "crates"
            } else {
                "module"
            }
            .into(),
        ]
    }

    fn evaluate<'a>(
        &self,
        cx: &Context<'_, 'a>,
        input: Option<&[Item<'a>]>,
    ) -> Result<Outcome<'a>, QueryError> {
        let store = cx.store;
        let patterns = self.patterns()?;
        let modules = match input {
            None if self.rust_sources => store
                .engine()
                .value_sources(&ValueQuery::RustModules)
                .collect(),
            None => store.of_kind("module").to_vec(),
            Some(items) => modules_of(store, items.iter().map(entity_of)),
        };
        let items = borrowed(modules.into_iter().filter(|module| {
            patterns
                .as_ref()
                .is_none_or(|patterns| patterns.is_match(&module.location.file))
                && self
                    .kind
                    .as_deref()
                    .is_none_or(|kind| module.subkind.as_deref() == Some(kind))
                && self.crate_name.as_deref().is_none_or(|name| {
                    let matches_name = |found: &str| is_named(&module.provider, found, name);
                    match attr(&module.attrs, "crate") {
                        Some(Value::Array(crates)) => crates
                            .iter()
                            .any(|candidate| candidate.as_str().is_some_and(matches_name)),
                        found => found.and_then(Value::as_str).is_some_and(matches_name),
                    }
                })
        }));
        Ok(Outcome::selection(ordered(items), Vec::new()))
    }

    fn diagnose(&self, check: &mut Diagnostics<'_, '_>) -> Result<(), QueryError> {
        let store = check.store;
        if let Some(name) = self.crate_name.as_deref()
            && let Some(detail) = missing_name_detail(store, name, Some("crate"))
        {
            check.record_limits([super::super::limits::limit("rust", "not-collected", detail)]);
        }
        let matches = self.matcher(store)?;
        let previous = check.input().map(|_| check.previous_declarations());
        let eligible = check.eligible();
        for provider in eligible {
            for file in store.universe(provider) {
                if !matches(file) {
                    continue;
                }
                check.add_scope_file(file.clone());
                if provider == COMPILER_PROVIDER
                    && is_declaration_file(file)
                    && previous.is_none_or(|previous| previous.contains(file))
                {
                    check.add_declaration_file(file.clone());
                }
            }
        }
        for limit in store.engine().read_limits(None) {
            if let Some(target) = &limit.target_file
                && (limit.provider.is_empty() || eligible.contains(&limit.provider))
                && matches(target)
            {
                check.add_scope_file(target.clone());
            }
        }
        if check.is_opening() {
            check.capture_matching(matches, self.globs.as_deref());
        }
        check.coverage(Coverage::Direct, None);
        Ok(())
    }

    fn doubt(&self, store: &Store<'_>, input: Option<&[Item<'_>]>) -> Option<String> {
        let modules = || store.of_kind("module").iter();
        let unknown = self
            .kind
            .as_deref()
            .filter(|kind| !FILE_KINDS.contains(kind));
        let unknown = unknown.and_then(|asked| {
            let kinds = modules().filter_map(|module| module.subkind.clone());
            no_such_name("kind of file", "Kinds", asked, kinds)
        });
        if unknown.is_some() {
            return unknown;
        }
        let patterns = self.patterns().ok()??;
        let matches = |file: &&&EngineEntity| patterns.is_match(&file.location.file);
        if input.is_some() || self.crate_name.is_some() || modules().any(|m| matches(&m)) {
            return None;
        }
        let listed = store.engine().repository_files()?;
        let file = listed.iter().find(|file| matches(&file))?;
        Some(format!(
            "No reader takes the files that match as code, such as {}. \
             repositoryFiles(...) lists files of every type.",
            file.location.file
        ))
    }
}

fn script_suffix_glob(glob: &str) -> bool {
    !glob.contains(['?', '[', ']', '{', '}']) && is_compiler_source(glob)
}

fn exact_rust_path(path: &str) -> bool {
    path.ends_with(".rs") && !path.contains(['*', '?', '[', ']', '{', '}', '\\'])
}

impl Args {
    fn patterns(&self) -> Result<Option<SourcePatterns>, QueryError> {
        self.globs
            .as_deref()
            .map(SourcePatterns::new)
            .transpose()
            .map_err(|message| QueryError::new("error", message))
    }
    fn matcher<'s>(
        &'s self,
        store: &'s Store<'_>,
    ) -> Result<impl Fn(&str) -> bool + 's, QueryError> {
        let patterns = self.patterns()?;
        let mut crates: Vec<(&str, Option<&str>)> = Vec::new();
        if self.crate_name.is_some() {
            crates = store
                .of_kind("package")
                .iter()
                .filter(|package| package.subkind.as_deref() == Some("crate"))
                .map(|package| {
                    let directory = package
                        .attrs
                        .as_ref()
                        .and_then(|attrs| attrs.get("directory"))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    (directory, package.name.as_deref())
                })
                .collect();
            crates
                .sort_by_key(|(directory, _)| std::cmp::Reverse(directory.encode_utf16().count()));
        }
        let crate_name = self.crate_name.as_deref();
        Ok(move |file: &str| {
            if patterns
                .as_ref()
                .is_some_and(|patterns| !patterns.is_match(file))
            {
                return false;
            }
            let Some(wanted) = crate_name else {
                return true;
            };
            let owner = crates
                .iter()
                .find(|(directory, _)| {
                    directory.is_empty()
                        || file
                            .strip_prefix(directory)
                            .is_some_and(|rest| rest.starts_with('/'))
                })
                .and_then(|(_, name)| *name);
            if owner.is_some_and(|owner| same_crate(owner, wanted)) {
                return true;
            }
            if file == "Cargo.toml" {
                return true;
            }
            file.strip_suffix("/Cargo.toml").is_some_and(|directory| {
                let folder = directory.rsplit('/').next().unwrap_or_default();
                same_crate(folder, wanted)
            })
        })
    }
}
