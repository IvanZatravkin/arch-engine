use std::borrow::Cow;
use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;

use arch_engine_engine::graph::Engine;
use arch_engine_types::graph::{ProviderCoverage, rank::Ranker};
use arch_engine_types::{EngineEntity, EngineRelation};

use super::rust_names::{RustNames, attr};

/// An entity in a result set: borrowed from the engine unless a join added attributes.
pub(super) type Item<'a> = Cow<'a, EngineEntity>;

pub(super) fn entity_of<'s>(item: &'s Item<'_>) -> &'s EngineEntity {
    item
}

/// What a limit may name a row of a data source by: its own id, or that of the code it describes.
pub(super) fn row_keys(row: &EngineEntity) -> impl Iterator<Item = &str> {
    let joined = attr(&row.attrs, "joinKey").filter(|_| row.kind == "extension");
    std::iter::once(row.id.as_str()).chain(joined)
}

type ByKey<'a> = HashMap<&'a str, Vec<&'a EngineRelation>>;

/// The indexes of `engine/store`, each built when a step first needs it.
pub(super) struct Store<'a> {
    engine: &'a Engine,
    ranker: Option<&'a dyn Ranker>,
    by_kind: OnceCell<HashMap<&'a str, Vec<&'a EngineEntity>>>,
    outgoing: OnceCell<ByKey<'a>>,
    incoming: OnceCell<ByKey<'a>>,
    by_site: OnceCell<ByKey<'a>>,
    modules: OnceCell<HashMap<&'a str, &'a EngineEntity>>,
    repository_files: OnceCell<HashMap<&'a str, &'a EngineEntity>>,
    rust_names: OnceCell<RustNames<'a>>,
    /// The rows of data sources, by provider, kind and each key.
    rows: OnceCell<HashSet<(&'a str, &'a str, &'a str)>>,
}

fn index_relations<'a>(
    relations: &'a [EngineRelation],
    key: impl Fn(&'a EngineRelation) -> Option<&'a str>,
) -> ByKey<'a> {
    let mut index = ByKey::new();
    for relation in relations {
        if let Some(key) = key(relation) {
            index.entry(key).or_default().push(relation);
        }
    }
    index
}

fn of_kinds<'a>(index: &ByKey<'a>, id: &str, kinds: &[&str]) -> Vec<&'a EngineRelation> {
    index
        .get(id)
        .into_iter()
        .flatten()
        .filter(|relation| kinds.contains(&relation.kind.as_str()))
        .copied()
        .collect()
}

impl<'a> Store<'a> {
    pub(super) fn new(engine: &'a Engine) -> Self {
        Self {
            engine,
            ranker: None,
            by_kind: OnceCell::new(),
            outgoing: OnceCell::new(),
            incoming: OnceCell::new(),
            by_site: OnceCell::new(),
            modules: OnceCell::new(),
            repository_files: OnceCell::new(),
            rust_names: OnceCell::new(),
            rows: OnceCell::new(),
        }
    }

    pub(super) fn with_ranker(mut self, ranker: &'a dyn Ranker) -> Self {
        self.ranker = Some(ranker);
        self
    }

    pub(super) fn ranker(&self) -> Option<&'a dyn Ranker> {
        self.ranker
    }

    pub(super) fn engine(&self) -> &'a Engine {
        self.engine
    }

    pub(super) fn rust_names(&self) -> &RustNames<'a> {
        self.rust_names.get_or_init(|| RustNames::read(self.engine))
    }

    pub(super) fn has_row(&self, provider: &str, kind: &str, key: &str) -> bool {
        let rows = self.rows.get_or_init(|| {
            let rows = self.of_kind("extension").iter();
            rows.flat_map(|row| {
                let kind = row.subkind.as_deref().unwrap_or_default();
                row_keys(row).map(move |key| (row.provider.as_str(), kind, key))
            })
            .collect()
        });
        rows.contains(&(provider, kind, key))
    }

    pub(super) fn of_kind(&self, kind: &str) -> &[&'a EngineEntity] {
        let index = self.by_kind.get_or_init(|| {
            let mut index: HashMap<&str, Vec<&EngineEntity>> = HashMap::new();
            for entity in self.engine.all_entities() {
                index.entry(&entity.kind).or_default().push(entity);
            }
            index
        });
        index.get(kind).map_or(&[], Vec::as_slice)
    }

    pub(super) fn get(&self, id: &str) -> Option<&'a EngineEntity> {
        self.engine.entity(id)
    }

    pub(super) fn endpoint(&self, relation: &EngineRelation, id: &str) -> Option<&'a EngineEntity> {
        self.get(id).or_else(|| {
            if relation.kind == "extension-link" {
                self.repository_file(id)
            } else {
                None
            }
        })
    }

    fn repository_file(&self, id: &str) -> Option<&'a EngineEntity> {
        let files = self.repository_files.get_or_init(|| {
            self.engine
                .repository_files()
                .unwrap_or_default()
                .iter()
                .chain(self.engine.module_files())
                .map(|file| (file.id.as_str(), file))
                .collect()
        });
        files.get(id).copied()
    }

    pub(super) fn outgoing(&self, id: &str, kinds: &[&str]) -> Vec<&'a EngineRelation> {
        let index = self.outgoing.get_or_init(|| {
            index_relations(self.engine.all_relations(), |relation| Some(&relation.from))
        });
        of_kinds(index, id, kinds)
    }

    pub(super) fn incoming(&self, id: &str, kinds: &[&str]) -> Vec<&'a EngineRelation> {
        let index = self.incoming.get_or_init(|| {
            index_relations(self.engine.all_relations(), |relation| {
                relation.to.as_deref()
            })
        });
        of_kinds(index, id, kinds)
    }

    pub(super) fn by_site(&self, site: &str, kinds: &[&str]) -> Vec<&'a EngineRelation> {
        let index = self.by_site.get_or_init(|| {
            index_relations(self.engine.all_relations(), |relation| {
                relation.site.as_deref()
            })
        });
        of_kinds(index, site, kinds)
    }

    pub(super) fn module_of(&self, entity: &EngineEntity) -> Option<&'a EngineEntity> {
        let modules = self.modules.get_or_init(|| {
            self.of_kind("module")
                .iter()
                .map(|module| (module.location.file.as_str(), *module))
                .collect()
        });
        modules.get(entity.location.file.as_str()).copied()
    }

    /// Everything the entities contain, at any depth.
    pub(super) fn descendants<'b>(
        &self,
        ids: impl Iterator<Item = &'b str>,
    ) -> Vec<&'a EngineEntity> {
        let mut found: IndexMap<&str, &EngineEntity> = IndexMap::new();
        let children = |id: &str| {
            self.outgoing(id, &["contains"])
                .into_iter()
                .filter_map(|relation| self.get(relation.to.as_deref()?))
                .collect::<Vec<_>>()
        };
        for id in ids {
            // Depth first, in relation order.
            let mut stack: Vec<&EngineEntity> = children(id).into_iter().rev().collect();
            while let Some(entity) = stack.pop() {
                if found.contains_key(entity.id.as_str()) {
                    continue;
                }
                found.insert(&entity.id, entity);
                stack.extend(children(&entity.id).into_iter().rev());
            }
        }
        found.into_values().collect()
    }

    pub(super) fn coverage(&self, provider: &str) -> Option<&'a ProviderCoverage> {
        self.engine
            .providers()
            .iter()
            .rev()
            .find(|coverage| coverage.provider == provider)
    }

    pub(super) fn universe(&self, provider: &str) -> &'a [String] {
        self.coverage(provider)
            .map_or(&[], |coverage| coverage.universe.as_slice())
    }
}
