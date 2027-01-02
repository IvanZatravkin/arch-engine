//! Packed rows have no conditional fields. Even a missing value has a tag.
use std::collections::{BTreeMap, BTreeSet, HashMap};

use arch_engine_types::graph::{LimitScope, ProviderOutput, ValueFacts, ValueIndex, ValueQuery};
use arch_engine_types::ts_types::{ImportGap, UncertainImportSite};
use arch_engine_types::{EngineEntity, EngineLimit, EngineLocation, EngineRelation};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::key::Query;

#[derive(Default)]
pub(super) struct Table<'a> {
    ids: HashMap<&'a str, usize>,
    pub(super) strings: Vec<&'a str>,
}

impl<'a> Table<'a> {
    fn id(&mut self, text: &'a str) -> usize {
        *self.ids.entry(text).or_insert_with(|| {
            self.strings.push(text);
            self.strings.len() - 1
        })
    }
}

pub(super) trait Field: Sized {
    type Packed;
    fn pack<'a>(&'a self, table: &mut Table<'a>) -> Self::Packed;
    fn unpack(row: Self::Packed, strings: &[String]) -> Self;
}

// One declaration for both directions. Destructuring the original forces
// new fields to be accounted for even when the provider has a Default.
macro_rules! row {
    ($name:ident, $source:ident { $($field:ident: $ty:ty,)* } $(skip $($skip:ident),+)?) => {
        #[derive(Serialize, Deserialize)]
        pub(super) struct $name {
            $($field: <$ty as Field>::Packed,)*
        }

        impl Field for $source {
            type Packed = $name;

            fn pack<'a>(&'a self, table: &mut Table<'a>) -> $name {
                let $source { $($field,)* $($($skip: _,)+)? } = self;
                $name { $($field: $field.pack(table),)* }
            }

            fn unpack(row: $name, strings: &[String]) -> Self {
                Self {
                    $($field: <$ty>::unpack(row.$field, strings),)*
                    $($($skip: Default::default(),)+)?
                }
            }
        }
    };
}

row!(Location, EngineLocation {
    file: String,
    line: u32,
    column: u32,
    end_line: Option<u32>,
    end_column: Option<u32>,
});

row!(Entity, EngineEntity {
    id: String,
    kind: String,
    subkind: Option<String>,
    provider: String,
    name: Option<String>,
    qualified_name: Option<String>,
    exported: Option<bool>,
    location: EngineLocation,
    certainty: String,
    text: Option<String>,
    attrs: Option<Value>,
});

row!(Relation, EngineRelation {
    kind: String,
    from: String,
    to: Option<String>,
    to_text: Option<String>,
    external: Option<bool>,
    site: Option<String>,
    provider: String,
    location: EngineLocation,
    certainty: String,
    resolved: bool,
    attrs: Option<Value>,
});

row!(
    Gap,
    ImportGap {
        specifier: String,
        runtime: bool,
        reason: String,
        location: EngineLocation,
    }
);

row!(
    Site,
    UncertainImportSite {
        gap: ImportGap,
        detailed_only: bool,
    }
);

row!(Limit, EngineLimit {
    provider: String,
    kind: String,
    detail: String,
    location: Option<EngineLocation>,
    relation: Option<String>,
    target_file: Option<String>,
    type_only: Option<bool>,
    path_kind: Option<String>,
    specifier: Option<String>,
    reason: Option<String>,
    import_gap: Option<ImportGap>,
});

row!(Scope, LimitScope {
    families: Vec<String>,
    subjects: Option<Vec<String>>,
    paths: Option<Vec<String>>,
});

row!(Facts, ValueFacts {
    source: Option<Box<EngineEntity>>,
    items: Vec<EngineEntity>,
    limits: Vec<EngineLimit>,
});

// Entities and relations have their own blocks. The query engine does not
// consume the extra report data in source_tree and wgsl.
row!(Metadata, ProviderOutput {
    provider: String,
    comments: BTreeMap<String, Vec<(u32, u32)>>,
    limits: Vec<EngineLimit>,
    limit_families: BTreeMap<usize, Vec<String>>,
    limit_scopes: BTreeMap<usize, LimitScope>,
    uncertain_import_sites: BTreeMap<String, UncertainImportSite>,
    values: ValueIndex,
    collected: BTreeSet<String>,
    source_globs: Vec<String>,
    excluded_directories: Vec<String>,
    universe: Vec<String>,
} skip entities, relations, source_tree, wgsl);

macro_rules! plain {
    ($($ty:ty),*) => {$(
        impl Field for $ty {
            type Packed = Self;
            fn pack<'a>(&'a self, _: &mut Table<'a>) -> Self { *self }
            fn unpack(row: Self, _: &[String]) -> Self { row }
        }
    )*};
}

plain!(u32, usize, bool, (u32, u32));

impl Field for String {
    type Packed = usize;

    fn pack<'a>(&'a self, table: &mut Table<'a>) -> usize {
        table.id(self)
    }

    fn unpack(id: usize, strings: &[String]) -> Self {
        strings[id].clone()
    }
}

impl<T: Field> Field for Option<T> {
    type Packed = Option<T::Packed>;

    fn pack<'a>(&'a self, table: &mut Table<'a>) -> Self::Packed {
        self.as_ref().map(|item| item.pack(table))
    }

    fn unpack(row: Self::Packed, strings: &[String]) -> Self {
        row.map(|item| T::unpack(item, strings))
    }
}

impl<T: Field> Field for Box<T> {
    type Packed = T::Packed;

    fn pack<'a>(&'a self, table: &mut Table<'a>) -> Self::Packed {
        self.as_ref().pack(table)
    }

    fn unpack(row: Self::Packed, strings: &[String]) -> Self {
        Box::new(T::unpack(row, strings))
    }
}

impl<T: Field> Field for Vec<T> {
    type Packed = Vec<T::Packed>;

    fn pack<'a>(&'a self, table: &mut Table<'a>) -> Self::Packed {
        self.iter().map(|item| item.pack(table)).collect()
    }

    fn unpack(row: Self::Packed, strings: &[String]) -> Self {
        row.into_iter()
            .map(|item| T::unpack(item, strings))
            .collect()
    }
}

impl Field for BTreeSet<String> {
    type Packed = Vec<usize>;

    fn pack<'a>(&'a self, table: &mut Table<'a>) -> Self::Packed {
        self.iter().map(|s| table.id(s)).collect()
    }

    fn unpack(row: Self::Packed, strings: &[String]) -> Self {
        row.into_iter().map(|id| strings[id].clone()).collect()
    }
}

impl<K: Field + Ord, V: Field> Field for BTreeMap<K, V> {
    type Packed = Vec<(K::Packed, V::Packed)>;

    fn pack<'a>(&'a self, table: &mut Table<'a>) -> Self::Packed {
        self.iter()
            .map(|(k, v)| (k.pack(table), v.pack(table)))
            .collect()
    }

    fn unpack(row: Self::Packed, strings: &[String]) -> Self {
        row.into_iter()
            .map(|(k, v)| (K::unpack(k, strings), V::unpack(v, strings)))
            .collect()
    }
}

impl Field for ValueQuery {
    type Packed = Query<usize>;

    fn pack<'a>(&'a self, table: &mut Table<'a>) -> Self::Packed {
        Query::from_query(self, |s| table.id(s))
    }

    fn unpack(row: Self::Packed, strings: &[String]) -> Self {
        match row {
            Query::Exports(f, n) => Self::Exports {
                file: strings[f].clone(),
                name: strings[n].clone(),
            },
            Query::Entries(n) => Self::Entries(strings[n].clone()),
            Query::IntrinsicJsx => Self::IntrinsicJsx,
            Query::ExternalJsx => Self::ExternalJsx,
            Query::RustModules => Self::RustModules,
        }
    }
}

#[derive(Serialize, Deserialize)]
pub(super) enum Json {
    Null,
    Bool(bool),
    I64(i64),
    U64(u64),
    F64(f64),
    Text(usize),
    List(Vec<Json>),
    Object(Vec<(usize, Json)>),
}

impl Field for Value {
    type Packed = Json;

    fn pack<'a>(&'a self, table: &mut Table<'a>) -> Json {
        match self {
            Self::Null => Json::Null,
            Self::Bool(b) => Json::Bool(*b),
            Self::Number(n) => {
                if let Some(u) = n.as_u64() {
                    Json::U64(u)
                } else if let Some(i) = n.as_i64() {
                    Json::I64(i)
                } else {
                    Json::F64(n.as_f64().expect("JSON number"))
                }
            }
            Self::String(s) => Json::Text(table.id(s)),
            Self::Array(items) => Json::List(items.pack(table)),
            Self::Object(fields) => Json::Object(
                fields
                    .iter()
                    .map(|(k, v)| (table.id(k), v.pack(table)))
                    .collect(),
            ),
        }
    }

    fn unpack(row: Json, strings: &[String]) -> Self {
        match row {
            Json::Null => Self::Null,
            Json::Bool(b) => b.into(),
            Json::I64(n) => n.into(),
            Json::U64(n) => n.into(),
            Json::F64(n) => n.into(),
            Json::Text(id) => Self::String(strings[id].clone()),
            Json::List(items) => Self::Array(Vec::<Value>::unpack(items, strings)),
            Json::Object(fields) => Self::Object(
                fields
                    .into_iter()
                    .map(|(k, v)| (strings[k].clone(), Self::unpack(v, strings)))
                    .collect(),
            ),
        }
    }
}
