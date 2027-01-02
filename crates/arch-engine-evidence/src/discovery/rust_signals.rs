//! Where Rust code may use an export without a relation that says so.

use std::collections::{HashMap, HashSet};

use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::{EngineEntity, EngineRelation};

use super::rust_text::RustText;
use super::{attr_str, is_rust_provider};

/// A name of another file, used here or possibly used here.
pub(super) const REL_USES_NAME: &str = "uses-name";

pub(super) struct Reexport {
    pub(super) file: String,
    pub(super) name: Option<String>,
    pub(super) alias: Option<String>,
}

pub(super) fn target_file<'a>(
    rel: &'a EngineRelation,
    mods: &HashMap<&str, &'a str>,
) -> Option<&'a str> {
    attr_str(&rel.attrs, "targetFile")
        .or_else(|| rel.to.as_deref().and_then(|id| mods.get(id).copied()))
}

pub(super) struct RustGapContext<'a> {
    pub(super) code: &'a [ProviderOutput],
    pub(super) exported: &'a [&'a EngineEntity],
    pub(super) reexports: &'a HashMap<String, Vec<Reexport>>,
    pub(super) users: &'a HashMap<&'a str, HashSet<&'a str>>,
    pub(super) explicit_importers: &'a HashMap<&'a str, HashSet<&'a str>>,
    /// Each `use module::*`, as the importing file and the module's.
    pub(super) globs: &'a [(&'a str, &'a str)],
    pub(super) text: &'a RustText<'a>,
}

pub(super) struct RustSignals<'a> {
    pub(super) rev_reexports: HashMap<&'a str, Vec<(&'a str, &'a Reexport)>>,
    /// The files that may use a name, by each name in the path and by the file of a module whose
    /// every name is meant. `true`: in a `macro_rules!` body, so that any file may use the path
    /// by calling the macro.
    pub(super) possible: HashMap<&'a str, HashSet<(&'a str, bool)>>,
}

pub(super) fn collect_signals<'a>(cx: &RustGapContext<'a>) -> RustSignals<'a> {
    let mut possible: HashMap<&'a str, HashSet<(&'a str, bool)>> = HashMap::new();
    let rust = cx.code.iter().filter(|p| is_rust_provider(&p.provider));
    let open = rust
        .flat_map(|p| &p.relations)
        .filter(|rel| rel.kind == REL_USES_NAME && !rel.resolved);
    for rel in open {
        let definition = rel.attrs.as_ref().is_some_and(|a| a["definition"] == true);
        let names = rel.to_text.iter().flat_map(|text| text.split("::"));
        for key in names.chain(attr_str(&rel.attrs, "targetFile")) {
            let files = possible.entry(key).or_default();
            files.insert((rel.location.file.as_str(), definition));
        }
    }

    let mut rev_reexports: HashMap<&'a str, Vec<(&'a str, &'a Reexport)>> = HashMap::new();
    for (barrel, list) in cx.reexports {
        for r in list {
            let barrels = rev_reexports.entry(r.file.as_str()).or_default();
            barrels.push((barrel.as_str(), r));
        }
    }
    RustSignals {
        rev_reexports,
        possible,
    }
}
