//! Distinct consumer file counts from existing resolved TS and Rust relations.

use std::collections::{HashMap, HashSet};

use arch_engine_types::graph::ProviderOutput;
use arch_engine_types::languages::Collector;
use arch_engine_types::{EngineEntity, EngineRelation, EngineSnapshot};

use super::provider_limits::{
    RustReading, report_hidden_users, report_missing_exports, report_uncounted,
};
use super::rust_gaps::emit_rust_gaps;
use super::rust_signals::{REL_USES_NAME, Reexport, RustGapContext, target_file};
use super::rust_text::{RustText, plain};
use super::{
    EXPORT_INDEX, REL_CALLS, REL_HERITAGE, REL_IMPORTS, REL_JSX, REL_REEXPORTS, attr_str,
    collector_of, gap, is_rust_provider, is_ts_provider,
};

const TS_USAGE_FAMILIES: [&str; 6] = [
    "relation:calls",
    "relation:constructs",
    "relation:jsx",
    "relation:references",
    "relation:type-references",
    REL_HERITAGE,
];
const TS_USAGE_RELS: [&str; 6] = [
    REL_CALLS,
    "constructs",
    REL_JSX,
    "references",
    "type-references",
    REL_HERITAGE,
];

fn is_default_export(decl: &EngineEntity) -> bool {
    decl.attrs
        .as_ref()
        .is_some_and(|attrs| attrs.get("defaultExport").is_some())
}

pub(super) struct UsageIndex<'a> {
    ts_complete: bool,
    rust_complete: bool,
    /// Something could hide a user of any TypeScript export, and a limit says what.
    ts_blocked: bool,
    /// Same for Rust exports.
    rust_blocked: bool,
    /// Rust declarations whose count is only a lower bound (see `rust_gaps`).
    lower_bound: HashSet<String>,
    users: HashMap<&'a str, HashSet<&'a str>>,
}

impl<'a> UsageIndex<'a> {
    pub(super) fn build(
        code: &'a [ProviderOutput],
        exported: &[&'a EngineEntity],
        head: &'a EngineSnapshot,
        output: &mut ProviderOutput,
    ) -> Self {
        let (mut ts_seen, mut ts_ok, mut rs_seen, mut rs_ok) = (false, true, false, true);
        for p in code.iter().filter(|p| p.collected.contains("declaration")) {
            match collector_of(&p.provider) {
                Some(Collector::TypeScript) => {
                    ts_seen = true;
                    ts_ok &= TS_USAGE_FAMILIES.iter().all(|f| p.collected.contains(*f));
                }
                Some(Collector::Rust) => {
                    rs_seen = true;
                    rs_ok &=
                        p.collected.contains(REL_IMPORTS) && p.collected.contains("relation:calls");
                }
                _ => {}
            }
        }
        if ts_seen && !ts_ok {
            gap(
                output,
                &[EXPORT_INDEX],
                None,
                None,
                "TypeScript usage relations incomplete; usingFiles omitted.".into(),
            );
        }
        if rs_seen && !rs_ok {
            gap(
                output,
                &[EXPORT_INDEX],
                None,
                None,
                "Rust imports or calls incomplete; usingFiles omitted.".into(),
            );
        }
        let mut idx = Self {
            ts_complete: ts_seen && ts_ok,
            rust_complete: rs_seen && rs_ok,
            ts_blocked: false,
            rust_blocked: false,
            lower_bound: HashSet::new(),
            users: HashMap::new(),
        };
        let reading = RustReading::of(code, head);
        if idx.ts_complete {
            let open = idx.collect_ts(code, exported);
            idx.ts_blocked =
                report_hidden_users(code, head, Collector::TypeScript, &reading, open, output);
        }
        if idx.rust_complete {
            idx.lower_bound = idx.collect_rust(code, exported, head, &reading, output);
            idx.rust_blocked =
                report_hidden_users(code, head, Collector::Rust, &reading, 0, output);
            report_missing_exports(&reading, output);
        }
        let uncounted = exported.iter().filter(|decl| is_default_export(decl));
        let uncounted: Vec<_> = uncounted.copied().collect();
        report_uncounted(&uncounted, "a default export", output);
        idx
    }

    pub(super) fn count(&self, decl: &EngineEntity) -> Option<usize> {
        // Nothing resolves to an unnamed default export, so its users are not counted.
        if is_default_export(decl) {
            return None;
        }
        let known = match collector_of(&decl.provider) {
            Some(Collector::TypeScript) => self.ts_complete,
            Some(Collector::Rust) => self.rust_complete,
            _ => false,
        };
        known.then(|| self.users.get(decl.id.as_str()).map_or(0, HashSet::len))
    }

    /// True only when `count` cannot be short: no unresolved or unread source could add a user.
    pub(super) fn complete(&self, decl: &EngineEntity) -> bool {
        if is_default_export(decl) {
            return false;
        }
        match collector_of(&decl.provider) {
            Some(Collector::TypeScript) => self.ts_complete && !self.ts_blocked,
            Some(Collector::Rust) => {
                self.rust_complete && !self.rust_blocked && !self.lower_bound.contains(&decl.id)
            }
            _ => false,
        }
    }

    fn record(&mut self, decl_id: &'a str, consumer: &'a str, owner_file: &str) {
        if consumer != owner_file {
            self.users.entry(decl_id).or_default().insert(consumer);
        }
    }

    fn collect_ts(&mut self, code: &'a [ProviderOutput], exported: &[&'a EngineEntity]) -> usize {
        let decl_files: HashMap<&str, &str> = exported
            .iter()
            .filter(|e| is_ts_provider(&e.provider))
            .map(|e| (e.id.as_str(), e.location.file.as_str()))
            .collect();
        let sites: HashMap<&str, &str> = code
            .iter()
            .filter(|p| is_ts_provider(&p.provider))
            .flat_map(|p| &p.entities)
            .filter(|e| e.kind == "site")
            .map(|e| (e.id.as_str(), e.location.file.as_str()))
            .collect();
        let mut unresolved = 0usize;
        for rel in code
            .iter()
            .filter(|p| is_ts_provider(&p.provider))
            .flat_map(|p| &p.relations)
        {
            if rel.external == Some(true) || !TS_USAGE_RELS.contains(&rel.kind.as_str()) {
                continue;
            }
            if !rel.resolved {
                unresolved += 1;
                continue;
            }
            if let Some(target) = rel.to.as_deref()
                && let Some(&owner) = decl_files.get(target)
            {
                let file = sites
                    .get(rel.from.as_str())
                    .copied()
                    .unwrap_or(rel.location.file.as_str());
                self.record(target, file, owner);
            }
        }
        unresolved
    }

    fn collect_rust(
        &mut self,
        code: &'a [ProviderOutput],
        exported: &[&'a EngineEntity],
        head: &'a EngineSnapshot,
        reading: &RustReading<'a>,
        output: &mut ProviderOutput,
    ) -> HashSet<String> {
        let decl_files: HashMap<&str, &str> = exported
            .iter()
            .filter(|e| is_rust_provider(&e.provider))
            .map(|e| (e.id.as_str(), e.location.file.as_str()))
            .collect();
        let mut by_name: HashMap<(&str, &str), Vec<&EngineEntity>> = HashMap::new();
        // a module may have the name of a function beside it
        let mut modules: HashMap<(&str, &str), &EngineEntity> = HashMap::new();
        for d in exported.iter().filter(|e| is_rust_provider(&e.provider)) {
            if let Some(n) = d.name.as_deref() {
                let n = plain(n);
                if d.subkind.as_deref() == Some("namespace") {
                    modules.insert((d.location.file.as_str(), n), d);
                    continue;
                }
                by_name
                    .entry((d.location.file.as_str(), n))
                    .or_default()
                    .push(d);
            }
        }
        let (mut mods, mut sites, mut res_map) = (HashMap::new(), HashMap::new(), HashMap::new());
        for e in code
            .iter()
            .filter(|p| is_rust_provider(&p.provider))
            .flat_map(|p| &p.entities)
        {
            if e.kind == "module" {
                mods.insert(e.id.as_str(), e.location.file.as_str());
            } else if e.kind == "site" {
                sites.insert(e.id.as_str(), e);
                if e.subkind.as_deref() == Some("use")
                    && let Some(r) = attr_str(&e.attrs, "resolution")
                {
                    res_map.insert(e.id.as_str(), r);
                }
            }
        }
        let reexports = collect_reexports(code, &mods);
        let mut explicit_importers: HashMap<&'a str, HashSet<&'a str>> = HashMap::new();
        let mut globs: Vec<(&'a str, &'a str)> = Vec::new();
        for rel in code
            .iter()
            .filter(|p| is_rust_provider(&p.provider))
            .flat_map(|p| &p.relations)
        {
            if rel.external == Some(true) {
                continue;
            }
            if rel.kind == REL_CALLS && rel.resolved {
                if let Some(target) = rel.to.as_deref() {
                    let consumer = sites
                        .get(rel.from.as_str())
                        .map_or(rel.location.file.as_str(), |s| s.location.file.as_str());
                    if let Some(&owner) = decl_files.get(target) {
                        self.record(target, consumer, owner);
                    } else if mods.contains_key(target) {
                        // Qualified calls through a re-export target the barrel module id;
                        // skip non-module ids so member calls cannot alias a namesake.
                        if let Some(decl) = resolve_rel_target(rel, &mods, &by_name, &reexports) {
                            self.record(decl.id.as_str(), consumer, &decl.location.file);
                        }
                    }
                }
            } else if rel.kind == REL_USES_NAME && rel.resolved {
                let consumer = rel.location.file.as_str();
                if rel
                    .attrs
                    .as_ref()
                    .is_some_and(|attrs| attrs["module"] == true)
                {
                    let name = attr_str(&rel.attrs, "targetName");
                    let key = target_file(rel, &mods).zip(name);
                    if let Some(decl) = key.and_then(|key| modules.get(&key)) {
                        self.record(decl.id.as_str(), consumer, &decl.location.file);
                    }
                } else if let Some(decl) = resolve_rel_target(rel, &mods, &by_name, &reexports) {
                    self.record(decl.id.as_str(), consumer, &decl.location.file);
                }
            } else if rel.kind == REL_IMPORTS
                && let Some(&consumer) = mods.get(rel.from.as_str())
                && rel.site.as_deref().is_none_or(|id| {
                    matches!(res_map.get(id).copied(), Some("local" | "unverified"))
                })
            {
                let Some(decl) = resolve_rel_target(rel, &mods, &by_name, &reexports) else {
                    let name = attr_str(&rel.attrs, "targetName").filter(|name| *name != "*");
                    let module = target_file(rel, &mods).filter(|_| name.is_none());
                    globs.extend(module.map(|module| (consumer, module)));
                    continue;
                };
                self.record(decl.id.as_str(), consumer, &decl.location.file);
                if consumer != decl.location.file {
                    explicit_importers
                        .entry(decl.id.as_str())
                        .or_default()
                        .insert(consumer);
                }
            }
        }
        emit_rust_gaps(
            &RustGapContext {
                code,
                exported,
                reexports: &reexports,
                users: &self.users,
                explicit_importers: &explicit_importers,
                globs: &globs,
                text: &RustText::read(&head.files, code, &reading.by_name_only),
            },
            output,
        )
    }
}

fn resolve_rel_target<'a>(
    rel: &'a EngineRelation,
    mods: &HashMap<&str, &'a str>,
    by_name: &HashMap<(&'a str, &'a str), Vec<&'a EngineEntity>>,
    reexports: &HashMap<String, Vec<Reexport>>,
) -> Option<&'a EngineEntity> {
    let file = target_file(rel, mods)?;
    let name = attr_str(&rel.attrs, "targetName").filter(|n| !n.is_empty() && *n != "*")?;
    resolve_rust(file, name, by_name, reexports, &mut HashSet::new())
}

fn collect_reexports(
    code: &[ProviderOutput],
    mods: &HashMap<&str, &str>,
) -> HashMap<String, Vec<Reexport>> {
    let mut out: HashMap<String, Vec<Reexport>> = HashMap::new();
    for rel in code
        .iter()
        .filter(|p| is_rust_provider(&p.provider))
        .flat_map(|p| &p.relations)
    {
        if rel.kind != REL_REEXPORTS || rel.external == Some(true) {
            continue;
        }
        let (Some(&barrel), Some(file)) = (mods.get(rel.from.as_str()), target_file(rel, mods))
        else {
            continue;
        };
        let name = attr_str(&rel.attrs, "targetName")
            .filter(|n| !n.is_empty() && *n != "*")
            .map(str::to_string);
        let alias = name
            .as_deref()
            .and_then(|_| attr_str(&rel.attrs, "alias"))
            .filter(|alias| !alias.is_empty())
            .map(str::to_string);
        out.entry(barrel.into()).or_default().push(Reexport {
            file: file.into(),
            name,
            alias,
        });
    }
    out
}

fn resolve_rust<'a>(
    file: &str,
    name: &str,
    by_name: &HashMap<(&'a str, &'a str), Vec<&'a EngineEntity>>,
    reexports: &HashMap<String, Vec<Reexport>>,
    visited: &mut HashSet<(String, String)>,
) -> Option<&'a EngineEntity> {
    if !visited.insert((file.into(), name.into())) {
        return None;
    }
    if let Some(cands) = by_name.get(&(file, name)) {
        if let [only] = cands.as_slice() {
            return Some(only);
        }
        let mut top = cands.iter().copied().filter(|d| d.qualified_name.is_none());
        let first = top.next()?;
        return top.next().is_none().then_some(first);
    }
    let mut found: Option<&'a EngineEntity> = None;
    for r in reexports.get(file)? {
        let next = match (r.name.as_deref(), r.alias.as_deref()) {
            (Some(orig), Some(alias)) if alias == name => orig,
            (Some(orig), None) if orig == name => orig,
            (None, None) => name,
            _ => continue,
        };
        if let Some(decl) = resolve_rust(&r.file, next, by_name, reexports, visited) {
            if found.is_some_and(|prev| prev.id != decl.id) {
                return None;
            }
            found = Some(decl);
        }
    }
    found
}
