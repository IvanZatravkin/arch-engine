//! Which TypeScript project reads which files.

use std::cell::OnceCell;
use std::collections::BTreeMap;

use arch_engine_engine::graph::unavailable::UnavailableProvider;
use arch_engine_engine::snapshot::resolve_snapshot_tsconfig;
use arch_engine_facts::util::assert_path;
use arch_engine_lang_ts::graph::typescript::{LiveSession, TypeScriptProvider};
use arch_engine_lang_ts::to_ts_program_input;
use arch_engine_tsrs::{TsProgram, TsSession};
use arch_engine_types::graph::Provider;
use arch_engine_types::snapshot::{Config, EngineSnapshot};
use arch_engine_types::ts::{ResolutionLimit, TsProgramInput};

use arch_engine_facts::model::FlowSide;

// @topic ts-compiler-adapter
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoCompiler {
    NoTsconfig,
    CompilerUnavailable,
}

impl NoCompiler {
    pub fn as_str(self) -> &'static str {
        match self {
            NoCompiler::NoTsconfig => "no-tsconfig",
            NoCompiler::CompilerUnavailable => "compiler-unavailable",
        }
    }
}

// @topic ts-compiler-adapter
/// The compiler session of one side, or why there is none.
#[derive(Clone)]
pub enum ReportQuery<'a> {
    Session(&'a dyn LiveSession),
    NotChecked { reason: NoCompiler, detail: String },
}

/// A program opened on first use.
struct Scope {
    input: TsProgramInput,
    program: OnceCell<Result<TsProgram, String>>,
}

impl Scope {
    fn program(&self) -> &Result<TsProgram, String> {
        self.program
            .get_or_init(|| TsProgram::open(&self.input).map_err(|error| error.to_string()))
    }
}

impl LiveSession for Scope {
    fn with_session(&self, run: &mut dyn FnMut(&mut TsSession<'_>)) -> Result<(), String> {
        match self.program() {
            Ok(program) => {
                program.with_session(|session| run(session));
                Ok(())
            }
            Err(error) => Err(error.clone()),
        }
    }

    fn syntax_error_files(&self) -> Vec<String> {
        match self.program() {
            Ok(program) => program.syntactic_diagnostic_files().to_vec(),
            Err(_) => Vec::new(),
        }
    }

    fn resolution_limits(&self) -> Vec<ResolutionLimit> {
        match self.program() {
            Ok(program) => program.resolution_limits(),
            Err(_) => Vec::new(),
        }
    }
}

#[derive(Clone, Copy)]
enum State<'a> {
    Session(&'a dyn LiveSession),
    Disabled,
    Uncaptured { tsconfig: &'a str, side: FlowSide },
    InvalidConfig(&'a str),
}

// @topic ts-compiler-adapter
pub struct ReportCompiler<'a> {
    pub files: &'a EngineSnapshot,
    state: State<'a>,
    imports_only: bool,
}

impl<'a> ReportCompiler<'a> {
    pub(crate) fn is_full_session(&self) -> bool {
        matches!(self.state, State::Session(_)) && !self.imports_only
    }

    /// Narrows the TypeScript provider to module import edges and their evidence gaps.
    pub fn imports_only(self) -> Self {
        Self {
            imports_only: true,
            ..self
        }
    }

    /// The side's graph provider; none when TypeScript is disabled.
    pub fn provider(&self) -> Option<Box<dyn Provider + 'a>> {
        match self.state {
            State::Session(session) => {
                let provider = TypeScriptProvider::new(session);
                Some(Box::new(if self.imports_only {
                    provider.imports_only()
                } else {
                    provider
                }))
            }
            State::Disabled => None,
            State::Uncaptured { tsconfig, .. } => Some(Box::new(UnavailableProvider::new(
                "typescript",
                format!("TypeScript files exist but {tsconfig} was not captured"),
            ))),
            State::InvalidConfig(message) => Some(Box::new(UnavailableProvider::new(
                "typescript",
                message.to_string(),
            ))),
        }
    }

    /// Opens the program if this is its first use.
    pub fn query(&self) -> ReportQuery<'a> {
        match self.state {
            State::Session(session) => match session.with_session(&mut |_| {}) {
                Ok(()) => ReportQuery::Session(session),
                Err(message) => ReportQuery::NotChecked {
                    reason: NoCompiler::CompilerUnavailable,
                    detail: format!("TypeScript compiler unavailable: {message}"),
                },
            },
            State::Disabled => ReportQuery::NotChecked {
                reason: NoCompiler::CompilerUnavailable,
                detail: "TypeScript disabled".to_string(),
            },
            State::Uncaptured { tsconfig, side } => ReportQuery::NotChecked {
                reason: NoCompiler::NoTsconfig,
                detail: format!("{tsconfig} was not captured at {}", side.as_str()),
            },
            State::InvalidConfig(message) => ReportQuery::NotChecked {
                reason: NoCompiler::CompilerUnavailable,
                detail: message.to_string(),
            },
        }
    }
}

// @topic ts-compiler-adapter
/// Validates an explicit tsconfig path before resolving it against `snapshot`.
pub fn checked_tsconfig(
    snapshot: &EngineSnapshot,
    tsconfig: Option<&str>,
) -> Result<(Option<String>, bool), String> {
    if let Some(explicit) = tsconfig {
        assert_path(explicit)?;
    }
    let config = Config {
        tsconfig: tsconfig.map(str::to_string),
        ..Config::default()
    };
    Ok(resolve_snapshot_tsconfig(snapshot, &config))
}

/// A root configuration that is listed but could not be read is a gap, not an absent one.
fn lists_root_config(snapshot: &EngineSnapshot) -> bool {
    ["tsconfig.json", "jsconfig.json"].iter().any(|name| {
        snapshot.links.contains_key(*name) || snapshot.uncaptured.iter().any(|e| e.path == *name)
    })
}

fn program_input(snapshot: &EngineSnapshot, tsconfig: Option<String>) -> TsProgramInput {
    let mut input = to_ts_program_input(snapshot, tsconfig, true);
    input.require_valid_config = true;
    input
}

// @topic ts-compiler-adapter
pub fn with_report_compiler<T>(
    snapshot: &EngineSnapshot,
    side: FlowSide,
    tsconfig: Option<&str>,
    include_type_script: Option<bool>,
    run: impl FnOnce(ReportCompiler<'_>) -> T,
) -> T {
    let disabled = include_type_script == Some(false);
    open_compiler(snapshot, side, tsconfig, disabled, false, run)
}

// @topic ts-compiler-adapter
/// As for a report, except that a capture with no root configuration and none named is read as
/// one program under the shared default options.
pub fn with_query_compiler<T>(
    snapshot: &EngineSnapshot,
    tsconfig: Option<&str>,
    run: impl FnOnce(ReportCompiler<'_>) -> T,
) -> T {
    open_compiler(snapshot, FlowSide::Head, tsconfig, false, true, run)
}

fn open_compiler<T>(
    snapshot: &EngineSnapshot,
    side: FlowSide,
    tsconfig: Option<&str>,
    disabled: bool,
    default_options: bool,
    run: impl FnOnce(ReportCompiler<'_>) -> T,
) -> T {
    let with = |state: State<'_>| {
        run(ReportCompiler {
            files: snapshot,
            state,
            imports_only: false,
        })
    };
    if disabled {
        return with(State::Disabled);
    }
    let (resolved, captured) = match checked_tsconfig(snapshot, tsconfig) {
        Ok(found) => found,
        Err(message) => return with(State::InvalidConfig(&message)),
    };
    let selected = match resolved {
        None if default_options && !lists_root_config(snapshot) => None,
        resolved => {
            let tsconfig = resolved.unwrap_or_else(|| "tsconfig.json".to_string());
            if !captured {
                return with(State::Uncaptured {
                    tsconfig: &tsconfig,
                    side,
                });
            }
            Some(tsconfig)
        }
    };
    let scope = Scope {
        input: program_input(snapshot, selected),
        program: OnceCell::new(),
    };
    with(State::Session(&scope))
}

// @topic ts-compiler-adapter
/// The files the captured project configuration selects; `None` when it cannot be opened.
pub fn configured_files(files: &BTreeMap<String, String>, tsconfig: &str) -> Option<Vec<String>> {
    let is_code = |path: &str| {
        let lower = path.to_ascii_lowercase();
        [".js", ".jsx", ".ts", ".tsx", ".cjs", ".cts", ".mjs", ".mts"]
            .iter()
            .any(|extension| lower.ends_with(extension))
    };
    // Bodies are emptied: only the configuration's file selection is read.
    let captured = files
        .iter()
        .map(|(path, text)| {
            let text = if is_code(path) {
                String::new()
            } else {
                text.clone()
            };
            (path.clone(), text)
        })
        .collect();
    let program = TsProgram::open(&TsProgramInput {
        files: captured,
        tsconfig: Some(tsconfig.to_string()),
        review: true,
        require_valid_config: true,
        ..TsProgramInput::default()
    })
    .ok()?;
    Some(program.configured_files().to_vec())
}

#[cfg(test)]
mod tests {
    use arch_engine_engine::to_engine_snapshot;
    use arch_engine_types::Snapshot;

    use super::*;

    fn snapshot(entries: &[(&str, &str)]) -> EngineSnapshot {
        let snapshot = Snapshot {
            label: "head".to_string(),
            files: entries
                .iter()
                .map(|(path, text)| (path.to_string(), text.to_string()))
                .collect(),
            ..Snapshot::default()
        };
        to_engine_snapshot(&snapshot, &Config::default())
    }

    #[test]
    fn a_query_reads_nested_configurations_without_a_root_one_as_one_program() {
        let snapshot = snapshot(&[
            (
                "one/tsconfig.json",
                r#"{"compilerOptions":{"strict":true}}"#,
            ),
            (
                "two/tsconfig.json",
                r#"{"compilerOptions":{"strict":false}}"#,
            ),
            ("one/a.ts", "export const a = 1;\n"),
            ("two/b.ts", "export const b = (\n"),
        ]);
        let broken = with_query_compiler(&snapshot, None, |compiler| match compiler.query() {
            ReportQuery::Session(session) => session.syntax_error_files(),
            ReportQuery::NotChecked { detail, .. } => panic!("{detail}"),
        });
        assert_eq!(broken, ["two/b.ts"]);
    }
}
