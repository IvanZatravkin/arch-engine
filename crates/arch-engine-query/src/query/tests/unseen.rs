//! An empty answer without a limit says that there is none. Every registered step is asked here.

use arch_engine_engine::graph::Engine;
use arch_engine_engine::graph::limits::{limit, location};
use arch_engine_types::graph::attach::{Family, JoinKey};
use arch_engine_types::graph::{ProviderOutput, SnapshotFacts};
use serde_json::{Value, json};

use super::super::{EngineQuery, steps};
use super::{crate_names, parsed};

const TABLE: Family = Family {
    kind: "table-by-file",
    provider: "data-table",
    key: JoinKey::File,
    link_roles: &[],
};

/// Two files of a crate that import each other, one with an import of nothing known, and something of every kind: name, kind, file.
const ITEMS: &str = "lamp package:crate Cargo.toml
    glass package:crate glass/Cargo.toml
    pad package:external <external>
    lint extension:cargo-lint Cargo.toml
    file-a module:production a.x
    file-b module:production b.x
    file-c module:production c.x
    Lamp declaration:class a.x
    Base declaration:class b.x
    light member:method a.x
    inner declaration:class a.x
    glow member:method a.x
    call site:call a.x
    call-glow site:call a.x
    import-b site:import a.x
    import-a site:import b.x
    import-pad site:import a.x
    import-out site:import c.x";

/// Kind, start, end and site. An import outside without a package has no end, and `~` is a folder.
const RELATIONS: &str = "imports file-a file-b import-b
    imports file-b file-a import-a
    imports file-b ~ import-a
    imports file-a pad import-pad
    imports file-c - import-out
    heritage Lamp Base -
    calls call Base call
    calls call-glow glow call-glow
    crate-dependency lamp glass -
    contains lamp file-a -
    contains lamp file-b -
    contains lamp lint -
    contains file-a Lamp -
    contains file-a import-b -
    contains file-a import-pad -
    contains file-b Base -
    contains file-b import-a -
    contains file-c import-out -
    contains Lamp light -
    contains light inner -
    contains light call -
    contains light call-glow -
    contains inner glow -";

const COLLECTED: &str = "module declaration member package package:crate package:external crates \
    extension:cargo-lint site site:call site:import imports heritage dependencies relation:calls \
    relation:constructs relation:jsx relation:references relation:type-references";

fn words(table: &str) -> impl Iterator<Item = Vec<&str>> {
    table.lines().map(|line| line.split_whitespace().collect())
}

fn entity<T: serde::de::DeserializeOwned>(provider: &str, row: &[&str], attrs: &Value) -> T {
    let (kind, subkind) = row[1].split_once(':').expect("kind and subkind");
    let at = json!({"file": row[2], "line": 1});
    parsed(
        &json!({"id": row[0], "name": row[0], "kind": kind, "subkind": subkind, "location": at,
        "provider": provider, "certainty": "syntax", "attrs": attrs}),
    )
}

/// `provider` reads the code and knows everything that a step can ask for. `hidden` was not read.
fn engine(provider: &str, unread: bool) -> Engine {
    let attrs = |row: &[&str]| match row[0] {
        "pad" => json!({"external": true}),
        "file-a" | "file-b" => json!({"crateId": "lamp"}),
        _ => json!({}),
    };
    let relation = |row: Vec<&str>| {
        let python_import = provider == "python" && row[0] == "imports";
        let from = if python_import { row[3] } else { row[1] };
        let [to, site] = [row[2], row[3]].map(|id| Some(id).filter(|id| !["-", "~"].contains(id)));
        parsed(
            &json!({"kind": row[0], "from": from, "to": to, "toText": row[2], "site": site,
            "resolved": true, "external": matches!(row[2], "pad" | "-"),
            "provider": provider, "certainty": "syntax",
            "location": {"file": "a.x"}, "attrs": {"heritage": "extends", "specifier": row[2]}}),
        )
    };
    let code = ProviderOutput {
        provider: provider.into(),
        entities: words(ITEMS)
            .map(|row| entity(provider, &row, &attrs(&row)))
            .collect(),
        relations: words(RELATIONS).map(relation).collect(),
        collected: COLLECTED.split_whitespace().map(str::to_string).collect(),
        universe: ["a.x", "b.x", "c.x"].map(str::to_string).into(),
        source_globs: vec!["**/*.x".into()],
        ..ProviderOutput::default()
    };
    let row = ["alpha", "extension:table-by-file", "a.x"];
    let attrs = json!({"joinKey": "a.x", "hits": 1});
    let table = ProviderOutput {
        provider: TABLE.provider.into(),
        entities: vec![entity(TABLE.provider, &row, &attrs)],
        collected: [TABLE.kind.into()].into(),
        ..ProviderOutput::default()
    };
    let mut folder = limit("", "uncaptured", "hidden was not captured".into());
    folder.location = Some(location("hidden", 0, 0));
    folder.path_kind = Some("directory".into());
    let readme = ["readme", "file:md", "README.md"];
    let facts = SnapshotFacts {
        uncaptured: Some(folder).into_iter().filter(|_| unread).collect(),
        repository_files: Some(vec![entity("repository", &readme, &json!({}))]),
        ..SnapshotFacts::default()
    };
    Engine::new(vec![code, table], facts).with_families([TABLE])
}

/// An input of each kind of item.
const INPUTS: &str = r#"["files"]
["declarations"]
["members"]
["sites",{"kind":"call"}]
["sites",{"kind":"import"}]
["files","c.x"],["sites",{"kind":"import"}]
["packages",{"kind":"crate"}]
["packages",{"kind":"external"}]
["extensions",{"kind":"cargo-lint"}]
["extensions",{"kind":"table-by-file"}]
["repositoryFiles","README.md"]
["files"],["links"]
["files"],["cycles"]"#;

/// The arguments to ask a step with. One that needs an argument fails until it is here.
fn arguments(step: &str) -> &'static str {
    match step {
        "targets" | "sources" => r#"[{}, {"kind": "imports"}, {"kind": "calls"}]"#,
        "imports" | "importedBy" | "reachable" => r#"[{}, {"external": true}]"#,
        "extensions" => r#"[{}, {"kind": "table-by-file"}, {"kind": "cargo-lint"}]"#,
        "valueExports" => r#"[{"file": "a.x", "name": "T"}]"#,
        "listEntries" => r#"["all"]"#,
        "heritage" => r#"["extends"]"#,
        "where" => r#"[{"gt": {"hits": 0}}]"#,
        "attach" => r#"[{"kind": "table-by-file", "as": "table"}]"#,
        "provider" => r#"["typescript"]"#,
        "join" => r#"["head-file"]"#,
        "orderBy" => r#"[{"attr": "hits", "direction": "asc"}]"#,
        "text" => r#"[["a", "l"]]"#,
        "near" => r#"["crop"]"#,
        "limit" => "[9]",
        _ => "[null]",
    }
}

#[test]
fn a_step_that_cannot_follow_its_input_says_so() {
    let engine = engine("typescript", false);
    let mut silent = Vec::new();
    for input in INPUTS.lines() {
        for step in steps::NAMES {
            let arguments: Vec<Value> = serde_json::from_str(arguments(step)).expect("arguments");
            for argument in arguments {
                let mut last = json!([step, argument]).to_string();
                last = last.replace(",null]", "]").replace(",{}]", "]");
                match engine.query_all(&json!(format!("[{input},{last}]"))) {
                    Ok(answer) => {
                        let gaps = answer.limits.len() + answer.unmeasured.len();
                        if answer.items.is_empty() && gaps == 0 {
                            silent.push(format!("{input} {last}"));
                        }
                    }
                    Err(error) => assert!(
                        ["can only open a query", "must follow opening files"]
                            .iter()
                            .any(|refusal| error.message.contains(refusal)),
                        "{input} {last}: {error}"
                    ),
                }
            }
        }
    }
    let there_is_none = [
        // All members and calls are in one file, and a cycle needs two.
        r#"["members"] ["cycles"]"#,
        r#"["sites",{"kind":"call"}] ["cycles"]"#,
        // An import calls nothing.
        r#"["sites",{"kind":"import"}] ["targets",{"kind":"calls"}]"#,
        r#"["files","c.x"],["sites",{"kind":"import"}] ["targets",{"kind":"calls"}]"#,
        // It leads outside, which these steps leave out, and nothing imports its file.
        r#"["files","c.x"],["sites",{"kind":"import"}] ["imports"]"#,
        r#"["files","c.x"],["sites",{"kind":"import"}] ["importedBy"]"#,
        r#"["files","c.x"],["sites",{"kind":"import"}] ["reachable"]"#,
        r#"["files","c.x"],["sites",{"kind":"import"}] ["cycles"]"#,
        // Its name has no such letters.
        r#"["files","c.x"],["sites",{"kind":"import"}] ["text",["a","l"]]"#,
        // Nothing contains a package.
        r#"["packages",{"kind":"crate"}] ["container"]"#,
        r#"["packages",{"kind":"external"}] ["container"]"#,
        // These items have another provider.
        r#"["extensions",{"kind":"table-by-file"}] ["provider","typescript"]"#,
        r#"["repositoryFiles","README.md"] ["provider","typescript"]"#,
        r#"["files"],["links"] ["provider","typescript"]"#,
        r#"["files"],["cycles"] ["provider","typescript"]"#,
    ];
    assert_eq!(silent, there_is_none);
}

/// Each query with the detail of its only limit, or with `-` if there is none.
const ANSWERS: &str = r#"["files"],["targets"],["limit",3] = targets() (step 2) can follow nothing that step 1 selected, so an empty answer would not mean none exist. It starts from: site.
["files"],["provider","ts"] = No provider is named "ts". Providers: data-table, typescript.
["files"],["provider","rust"] = -
["files",{"kind":"tests"}] = No kind of file is named "tests". Kinds: production.
["files",{"kind":"test"}] = -
["files","*.md"] = No reader takes the files that match as code, such as README.md. repositoryFiles(...) lists files of every type.
["files",{"glob":"*.md","kind":"production"}] = No reader takes the files that match as code, such as README.md. repositoryFiles(...) lists files of every type.
["files",{"glob":"a.x","kind":"test"}] = -
["files","absent.x"] = -
["repositoryFiles","docs/*.md"] = -
["files","b.x"],["imports",{"external":true}] = -
["files","c.x"],["imports",{"external":true}] = The import at c.x:1 leads to nothing that is listed here; it may name a package outside. Ask sites({kind: "import"}) for every import.
["files","c.x"],["sites",{"kind":"import"}],["imports",{"external":true,"typeOnly":true}] = -
["files","c.x"],["sites",{"kind":"import"}],["reachable",{"external":true,"typeOnly":true}] = -
["files","c.x"],["reachable",{"external":true,"typeOnly":false}] = The import at c.x:1 leads to nothing that is listed here; it may name a package outside. Ask sites({kind: "import"}) for every import.
["files","c.x"],["imports"] = -"#;

#[test]
fn a_name_that_nobody_has_or_a_file_that_nobody_read_is_a_limit() {
    let check = |engine: &Engine, answers: &str| {
        for (query, expected) in answers.lines().filter_map(|line| line.split_once(" = ")) {
            let answer = engine
                .query_all(&json!(format!("[{query}]")))
                .expect("query");
            let details: Vec<_> = answer.limits.iter().map(|l| l.detail.as_str()).collect();
            let expected = Some(expected).filter(|detail| *detail != "-");
            assert!(answer.items.is_empty(), "{query}: {:?}", answer.items);
            assert_eq!(details, Vec::from_iter(expected), "{query}");
        }
    };
    check(&engine("typescript", false), ANSWERS);
    check(
        &engine("typescript", true),
        r#"["repositoryFiles","hidden/*.md"] = Folders that were not read may hold such files: hidden.
["repositoryFiles","docs/*.md"] = -"#,
    );
    let python = engine("python", false);
    let imports = json!([["files", "a.x"], ["targets", {"kind": "imports"}]]);
    let found = python.query_all(&imports).expect("query").items;
    let names = found.iter().filter_map(|item| item.name.as_deref());
    assert_eq!(names.collect::<Vec<_>>(), ["pad", "file-b"]);
    check(
        &python,
        r#"["files","c.x"],["targets",{"kind":"imports"}] = The import at c.x:1 leads to nothing that is listed here; it may name a package outside. Ask sites({kind: "import"}) for every import."#,
    );
    let manifest = "[package]\nname = \"lamp\"\n[dependencies]\nglass = \"1\"\n";
    let lib = "mod dark;\nuse glass::Pane;\n";
    let rust = [
        ("Cargo.toml", manifest),
        ("src/lib.rs", lib),
        ("src/dark.rs", ""),
    ];
    check(
        &crate_names::engine(&rust),
        r#"["files","src/lib.rs"],["links"] = The import at src/lib.rs:2 leads to nothing that is listed here; it may name a package outside. Ask sites({kind: "use"}) for every import.
["files","src/lib.rs"],["sites",{"kind":"use"}],["links"] = The import at src/lib.rs:2 leads to nothing that is listed here; it may name a package outside. Ask sites({kind: "use"}) for every import.
["files","src/dark.rs"],["links"] = -"#,
    );
}
