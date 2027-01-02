//! What an empty answer leaves open when nothing else in the answer says so.

use arch_engine_types::ts_types::{EngineEntity, EngineLimit};
use serde_json::Value;

use super::limits::limit;
use super::schema::attr;
use super::store::{Item, Store};
use super::surface::Operation;
use super::traverse::{external_package, is_import_site};

/// Whether a step that starts from `origin` can follow the item. Any other word is a kind.
fn follows(store: &Store<'_>, origin: &str, item: &EngineEntity) -> bool {
    let is_crate = || item.kind == "package" && item.subkind.as_deref() == Some("crate");
    match origin {
        "code file" => store.module_of(item).is_some(),
        // A row of a data source may name a file, but the gaps of that file stay unknown.
        "code" => item.kind != "extension" && store.module_of(item).is_some(),
        "import site" => is_import_site(item),
        "crate" => is_crate(),
        "file of a crate" => attr(&item.attrs, "crateId").is_some(),
        "crate with lints of its own" => {
            is_crate() && attr(&item.attrs, "lintsInherited") != Some(&Value::Bool(true))
        }
        "crate lint" => item.subkind.as_deref() == Some("cargo-lint"),
        // Rust files have no links to such packages.
        "outside package" => external_package(item) && item.provider != "rust",
        kind => item.kind == kind,
    }
}

/// The limit for the first step that found nothing, if that may not mean that there is nothing.
/// It belongs only into an answer without any other limit.
pub(super) fn unseen<'a>(
    store: &Store<'a>,
    operation: &dyn Operation,
    starts_from: Option<&[&str]>,
    (index, label): (usize, &str),
    input: Option<&[Item<'a>]>,
) -> Option<EngineLimit> {
    let first = input.and_then(<[_]>::first);
    let detail = if let (Some(origins), Some(first)) = (starts_from, first)
        && !(input?.iter()).any(|item| origins.iter().any(|origin| follows(store, origin, item)))
    {
        let (starts, instead) = match (origins, first.kind.as_str()) {
            ([], _) => ("no selection".into(), FIRST),
            (_, "extension") => (origins.join(", "), FROM_ROWS),
            (_, "package") => (origins.join(", "), FROM_PACKAGES),
            _ => (origins.join(", "), ""),
        };
        let number = index + 1;
        format!(
            "{label} (step {number}) can follow nothing that step {index} selected, so an empty answer would not mean none exist. It starts from: {starts}.{instead}"
        )
    } else {
        operation.doubt(store, input)?
    };
    Some(limit("repository", "not-collected", detail))
}

const FIRST: &str =
    " Ask it as the first step; attach(...) adds the rows of a data source to selected code.";
const FROM_ROWS: &str = " Select code and add the rows with attach(...), or use join(\"head-file\") for rows about files.";
const FROM_PACKAGES: &str = " Ask files({crate}) for the files of a crate and importedBy({external: true}) for the users of an outside package.";
