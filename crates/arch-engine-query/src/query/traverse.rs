use std::{borrow::Cow, collections::HashSet};

use arch_engine_engine::snapshot::js_locale_cmp;
use arch_engine_types::languages::{Language, language_for_path};
use arch_engine_types::ts_types::{EngineEntity, EngineLimit, EngineRelation};
use indexmap::IndexMap;
use serde_json::Value;

use super::limits::limit;
use super::schema::{Argument, Kind, RELATION_KINDS, attr, is_blank, names_only_types};
use super::store::{Item, Store};
use super::surface::Outcome;

pub(super) const TARGETS: &[&str] = &[
    "calls",
    "constructs",
    "jsx",
    "references",
    "type-references",
];
/// A Rust path written in full, which links two files like a `use` of it.
const PATH_USES: &str = "path-uses";
pub(super) const IMPORTS: &[&str] = &["imports", "re-exports", PATH_USES];
pub(super) const TARGET_FAMILIES: [&str; 5] = [
    "relation:calls",
    "relation:constructs",
    "relation:jsx",
    "relation:references",
    "relation:type-references",
];

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Edge {
    pub(super) kind: Option<String>,
    pub(super) role: Option<String>,
}

impl Edge {
    pub(super) fn parse(arg: Argument<'_>) -> Result<Self, super::schema::QueryError> {
        arg.check(|v| {
            Kind::Shape(&[("kind", Kind::OneOf(RELATION_KINDS)), ("role", Kind::Text)]).accepts(v)
        })?;
        let kind = arg.text("kind");
        let role = arg.text("role");
        if let Some(role) = role.as_deref()
            && (kind.as_deref() != Some("extension-link") || is_blank(role))
        {
            return Err(arg.error("role requires a nonempty extension-link role."));
        }
        Ok(Self { kind, role })
    }

    /// The relations of the asked kind. A caller asks for imports, however they are written.
    pub(super) fn kinds(&self) -> Option<Vec<&str>> {
        self.kind.as_deref().map(|kind| {
            let mut kinds = vec![kind];
            if self.follows_written_paths() {
                kinds.push(PATH_USES);
            }
            kinds
        })
    }

    pub(super) fn follows_written_paths(&self) -> bool {
        self.kind.as_deref() == Some(IMPORTS[0])
    }

    pub(super) fn families(&self, extra: &[&str]) -> Vec<String> {
        match self.kind.as_deref() {
            None => TARGET_FAMILIES
                .iter()
                .chain(extra)
                .map(|family| family.to_string())
                .collect(),
            Some(kind) if IMPORTS.contains(&kind) => vec!["imports".into()],
            Some(kind) => vec![format!("relation:{kind}")],
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct ImportFilter {
    pub(super) external: Option<bool>,
    pub(super) type_only: Option<bool>,
}

impl ImportFilter {
    pub(super) fn parse(arg: Argument<'_>) -> Result<Self, super::schema::QueryError> {
        arg.check(|v| {
            Kind::Shape(&[("external", Kind::Flag), ("typeOnly", Kind::Flag)]).accepts(v)
        })?;
        Ok(Self {
            external: arg.flag("external"),
            type_only: arg.flag("typeOnly"),
        })
    }
}

pub(super) fn scoped(family: &str, kind: Option<&str>) -> Vec<String> {
    vec![kind.map_or_else(|| family.into(), |kind| format!("{family}:{kind}"))]
}

pub(super) fn external_package(entity: &EngineEntity) -> bool {
    entity.kind == "package" && attr(&entity.attrs, "external") == Some(&Value::Bool(true))
}

/// Keep exactly the relations with a selected endpoint, including repeated paths to one item.
pub(super) fn walk<'a>(
    relations: impl Iterator<Item = &'a EngineRelation>,
    endpoint: impl Fn(&EngineRelation) -> Option<&'a EngineEntity>,
) -> Outcome<'a> {
    let (items, walked) = relations
        .filter_map(|relation| endpoint(relation).map(|item| (Cow::Borrowed(item), relation)))
        .unzip();
    Outcome::selection(ordered(items), walked)
}

pub(super) fn is_import_site(entity: &EngineEntity) -> bool {
    entity.kind == "site" && matches!(entity.subkind.as_deref(), Some("import" | "use"))
}

pub(super) fn is_external(relation: &EngineRelation) -> bool {
    relation.external == Some(true)
}

pub(super) fn import_matches(
    relation: &EngineRelation,
    type_only: Option<bool>,
    external: Option<bool>,
) -> bool {
    type_only.is_none_or(|wanted| {
        names_only_types(relation) == wanted
            || (!wanted && attr(&relation.attrs, "runtime") == Some(&Value::Bool(true)))
    }) && is_external(relation) == (external == Some(true))
}

/// Unique by id, ordered by place.
pub(super) fn ordered(entities: Vec<Item<'_>>) -> Vec<Item<'_>> {
    let mut unique: IndexMap<String, Item<'_>> = IndexMap::new();
    for entity in entities {
        unique.insert(entity.id.clone(), entity);
    }
    let mut entities: Vec<Item<'_>> = unique.into_values().collect();
    entities.sort_by(|a, b| {
        js_locale_cmp(&a.location.file, &b.location.file)
            .then(a.location.line.cmp(&b.location.line))
            .then(a.location.column.cmp(&b.location.column))
            .then_with(|| js_locale_cmp(&a.id, &b.id))
    });
    entities
}

pub(super) fn borrowed<'a>(entities: impl IntoIterator<Item = &'a EngineEntity>) -> Vec<Item<'a>> {
    entities.into_iter().map(Cow::Borrowed).collect()
}

/// `ofKind`: every entity of the kind, or those the input holds.
pub(super) fn held<'a>(
    store: &Store<'a>,
    input: Option<&[Item<'a>]>,
    kind: &str,
) -> Vec<&'a EngineEntity> {
    let Some(input) = input else {
        return store.of_kind(kind).to_vec();
    };
    let is_go_module = |entity: &EngineEntity| entity.kind == "module" && entity.provider == "go";
    let go_files: HashSet<&str> = input
        .iter()
        .filter(|entity| is_go_module(entity))
        .map(|entity| entity.location.file.as_str())
        .collect();
    let holders = input
        .iter()
        .filter(|entity| !is_go_module(entity))
        .map(|entity| entity.id.as_str());
    let mut found = store.descendants(holders);
    found.retain(|entity| entity.kind == kind);
    if !go_files.is_empty() {
        found.extend(store.of_kind(kind).iter().filter(|entity| {
            entity.provider == "go" && go_files.contains(entity.location.file.as_str())
        }));
    }
    found
}

pub(super) fn modules_of<'a, 'i>(
    store: &Store<'a>,
    input: impl Iterator<Item = &'i EngineEntity>,
) -> Vec<&'a EngineEntity> {
    input.filter_map(|entity| store.module_of(entity)).collect()
}

/// The modules whose imports a step follows. An import site stands for itself.
pub(super) fn importing_modules<'a, 'i>(
    store: &Store<'a>,
    input: impl Iterator<Item = &'i EngineEntity>,
) -> Vec<&'a EngineEntity> {
    modules_of(store, input.filter(|entity| !is_import_site(entity)))
}

/// The files of these modules.
pub(super) fn importing_files<'a>(
    store: &Store<'a>,
    input: Option<&[Item<'a>]>,
) -> HashSet<&'a str> {
    let input = input.unwrap_or_default().iter().map(|item| &**item);
    let modules = importing_modules(store, input).into_iter();
    modules
        .map(|module| module.location.file.as_str())
        .collect()
}

pub(super) fn import_relations_for_sites<'a, 'i>(
    store: &Store<'a>,
    sites: impl Iterator<Item = &'i EngineEntity>,
) -> Vec<&'a EngineRelation> {
    sites
        .flat_map(|site| store.by_site(&site.id, IMPORTS))
        .collect()
}

/// Python imports start at sites, including those inside functions.
pub(super) fn module_edges<'a>(
    store: &Store<'a>,
    module: &EngineEntity,
    reverse: bool,
) -> Vec<&'a EngineRelation> {
    if reverse {
        return store.incoming(&module.id, IMPORTS);
    }
    if module.provider != "python" {
        return store.outgoing(&module.id, IMPORTS);
    }
    let sites = store.descendants(std::iter::once(module.id.as_str()));
    import_relations_for_sites(
        store,
        sites
            .into_iter()
            .filter(|site| site.kind == "site" && site.subkind.as_deref() == Some("import")),
    )
}

pub(super) fn import_end<'a>(
    store: &Store<'a>,
    edge: &EngineRelation,
    reverse: bool,
) -> Option<&'a EngineEntity> {
    let id = if reverse {
        edge.from.as_str()
    } else {
        edge.to.as_deref()?
    };
    let entity = store.get(id)?;
    if reverse && entity.kind == "site" {
        store.module_of(entity)
    } else {
        Some(entity)
    }
}

pub(super) fn scalar_equals(actual: Option<&Value>, wanted: &Value) -> bool {
    match (actual, wanted) {
        (Some(Value::Number(actual)), Value::Number(wanted)) => actual.as_f64() == wanted.as_f64(),
        (Some(actual), wanted) => !actual.is_object() && !actual.is_array() && actual == wanted,
        (None, _) => false,
    }
}

pub(super) fn is_rust_file(entity: &EngineEntity) -> bool {
    language_for_path(&entity.location.file).is_some_and(|found| found.language == Language::Rust)
}

/// Rust files have no links to packages outside, and an empty answer must not look complete.
pub(super) fn rust_packages_limit() -> EngineLimit {
    let detail = "Packages used by Rust files are not listed here. \
        Ask packages(...) or sites({kind: \"use\"}).";
    limit("rust", "not-collected", detail.into())
}

pub(super) fn same_crate(written: &str, asked: &str) -> bool {
    written.len() == asked.len()
        && written.bytes().zip(asked.bytes()).all(|(written, asked)| {
            (if written == b'_' { b'-' } else { written })
                == (if asked == b'_' { b'-' } else { asked })
        })
}

/// Whether a package of `provider` called `written` has the asked name.
pub(super) fn is_named(provider: &str, written: &str, asked: &str) -> bool {
    if provider == "rust" {
        same_crate(written, asked)
    } else {
        written == asked
    }
}

pub(super) fn missing_name_detail(
    store: &Store<'_>,
    asked: &str,
    kind: Option<&str>,
) -> Option<String> {
    let packages: Vec<_> = store
        .of_kind("package")
        .iter()
        .filter(|package| kind.is_none_or(|kind| package.subkind.as_deref() == Some(kind)))
        .collect();
    if packages.iter().any(|package| {
        let name = package.name.as_deref();
        name.is_some_and(|found| is_named(&package.provider, found, asked))
    }) {
        return None;
    }

    let names = packages.iter().filter_map(|package| package.name.clone());
    if kind == Some("crate") {
        no_such_name("crate", "Crates", asked, names)
    } else {
        no_such_name("package", "Packages", asked, names)
    }
}

/// Says that nobody has the asked name, and lists the names there are. None if it is among them.
pub(super) fn no_such_name(
    what: &str,
    all: &str,
    asked: &str,
    names: impl Iterator<Item = String>,
) -> Option<String> {
    let mut names: Vec<String> = names.collect();
    if names.iter().any(|name| name == asked) {
        return None;
    }
    names.sort();
    names.dedup();
    let mut detail = format!("No {what} is named \"{asked}\".");
    if !names.is_empty() {
        let shown = names.iter().take(20).cloned().collect::<Vec<_>>();
        detail.push_str(&format!(" {all}: {}", shown.join(", ")));
        if names.len() > 20 {
            detail.push_str(&format!(", ... and {} others", names.len() - 20));
        }
        detail.push('.');
    }
    Some(detail)
}

/// Says that an import leads to nothing the repository has, if one does: an import site of `input`,
/// or any import in the files of the rest. Only what the step follows counts, as `follows` says.
/// Not every reader links a file to the packages outside that it uses.
pub(super) fn unlisted_import<'a>(
    store: &Store<'a>,
    input: Option<&[Item<'a>]>,
    follows: impl Fn(&EngineRelation) -> bool,
) -> Option<String> {
    let files = importing_files(store, input);
    let selected = input.unwrap_or_default().iter();
    let selected: HashSet<&str> = selected
        .filter(|item| is_import_site(item))
        .map(|item| item.id.as_str())
        .collect();
    let sites = store.of_kind("site").iter();
    let site = sites
        .filter(|site| is_import_site(site))
        .filter(|site| {
            selected.contains(site.id.as_str()) || files.contains(site.location.file.as_str())
        })
        .find(|site| {
            let ends = store.by_site(&site.id, IMPORTS);
            let missing = |end: &&EngineRelation| import_end(store, end, false).is_none();
            ends.is_empty() || ends.iter().any(|end| follows(end) && missing(end))
        })?;
    let (file, line) = (&site.location.file, site.location.line);
    let kind = site.subkind.as_deref()?;
    Some(format!(
        "The import at {file}:{line} leads to nothing that is listed here; it may name a package \
            outside. Ask sites({{kind: \"{kind}\"}}) for every import."
    ))
}
