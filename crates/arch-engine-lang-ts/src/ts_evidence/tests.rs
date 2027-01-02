use arch_engine_tsrs::{TsProgram, utf16::slice_utf16};

use super::collect_typescript_evidence;
use crate::to_ts_program_input;
use arch_engine_engine::to_engine_snapshot;
use arch_engine_types::{Config, Snapshot};

/// Expected values from arch-engine on the same files: sources by `localeCompare`, written
/// CommonJS names in statement order, undeclared packages before unresolved paths.
#[test]
fn modules_exports_and_import_limits_come_in_the_order_of_arch_engine() {
    let files = [
        ("B.ts", "export const big = 1;\n"),
        ("a.ts", "import './missing';\nimport 'nope';\n"),
        ("d.js", "module.exports = { zeta: 1, Alpha: 2, beta: 3 };\n"),
    ];
    let snapshot = Snapshot {
        files: files.map(|(k, v)| (k.into(), v.into())).into(),
        ..Default::default()
    };
    let engine = to_engine_snapshot(&snapshot, &Config::default());
    let program = TsProgram::open(&to_ts_program_input(&engine, None, true)).unwrap();
    let output = program.with_session(|session| {
        collect_typescript_evidence(session, &engine, Vec::new(), None, Vec::new()).unwrap()
    });
    let modules: Vec<(&str, Vec<&str>)> = output
        .evidence
        .modules
        .iter()
        .map(|m| {
            let exports = m.exports.iter().map(|e| e.name.as_str()).collect();
            (m.file.as_str(), exports)
        })
        .collect();
    assert_eq!(
        modules,
        [
            ("a.ts", vec![]),
            ("B.ts", vec!["big"]),
            ("d.js", vec!["zeta", "Alpha", "beta"]),
        ]
    );
    let imports: Vec<&str> = output
        .limits
        .iter()
        .filter(|l| l.kind == "unresolved-import")
        .map(|l| l.detail.as_str())
        .collect();
    assert_eq!(
        imports,
        [
            "Import 'nope' is undeclared or could not be resolved in installed dependencies",
            "import './missing' did not resolve",
        ]
    );
}

#[test]
fn before_m7_slice_utf16_discriminators_keep_current_results() {
    let text = "a😀b";
    assert_eq!(
        [
            slice_utf16(text, 1, 2),
            slice_utf16(text, 2, 3),
            slice_utf16(text, 3, 2),
            slice_utf16(text, 4, 5),
        ],
        ["😀", "", "", ""]
    );
}

/// Each variable declaration's initializer kind, as the replay graph records it.
#[test]
fn variable_initializers_say_function_or_call_without_source_text() {
    let source = "export const arrow = () => 1;\n\
        export const bare = x => x;\n\
        export const generic = <T,>(v: T) => v;\n\
        export const fnExpr = function () { return 1; };\n\
        export const parens = (() => 1);\n\
        export const memoed = memo(Inner);\n\
        export const reactMemo = React.memo(Inner);\n\
        export const fwd = forwardRef<Props>(render);\n\
        export const plain = makeThing();\n\
        export const literal = 3;\n";
    let files = [("a.ts", source)];
    let snapshot = Snapshot {
        files: files.map(|(k, v)| (k.into(), v.into())).into(),
        ..Default::default()
    };
    let engine = to_engine_snapshot(&snapshot, &Config::default());
    let program = TsProgram::open(&to_ts_program_input(&engine, None, true)).unwrap();
    let output = program.with_session(|session| {
        collect_typescript_evidence(session, &engine, Vec::new(), None, Vec::new()).unwrap()
    });
    let attrs: std::collections::BTreeMap<&str, String> = output
        .entities
        .iter()
        .filter(|e| e.kind == "declaration" && e.subkind.as_deref() == Some("variable"))
        .filter_map(|e| {
            let name = e.name.as_deref()?;
            let a = e.attrs.as_ref()?.as_object()?;
            let text = match (a.get("initializer")?.as_str()?, a.get("initializerCallee")) {
                ("call", Some(callee)) => format!("call {}", callee.as_str()?),
                (kind, _) => kind.to_string(),
            };
            Some((name, text))
        })
        .collect();
    assert_eq!(
        attrs.into_iter().collect::<Vec<_>>(),
        [
            ("arrow", "function".to_string()),
            ("bare", "function".to_string()),
            ("fnExpr", "function".to_string()),
            ("fwd", "call forwardRef".to_string()),
            ("generic", "function".to_string()),
            ("memoed", "call memo".to_string()),
            ("parens", "function".to_string()),
            ("plain", "call makeThing".to_string()),
            ("reactMemo", "call React.memo".to_string()),
        ]
    );
}
