use arch_engine_types::{
    EngineSnapshot,
    graph::{ValueQuery, ValueRequest},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(super) const FORMAT: u8 = 1;

#[derive(Serialize, Deserialize, Eq, PartialEq, Ord, PartialOrd)]
pub(super) enum Query<T> {
    Exports(T, T),
    Entries(T),
    IntrinsicJsx,
    ExternalJsx,
    RustModules,
}

impl<T> Query<T> {
    // @topic saved-readings
    pub(super) fn from_query<'a>(
        query: &'a ValueQuery,
        mut string: impl FnMut(&'a str) -> T,
    ) -> Self {
        match query {
            ValueQuery::Exports { file, name } => Self::Exports(string(file), string(name)),
            ValueQuery::Entries(name) => Self::Entries(string(name)),
            ValueQuery::IntrinsicJsx => Self::IntrinsicJsx,
            ValueQuery::ExternalJsx => Self::ExternalJsx,
            ValueQuery::RustModules => Self::RustModules,
        }
    }
}

// @topic saved-readings
#[derive(Debug, PartialEq, Eq)]
pub struct Key(pub(super) String);

impl Key {
    // @topic saved-readings
    pub fn new(
        snapshot: &EngineSnapshot,
        project: Option<&str>,
        plan: &str,
        values: &[ValueRequest],
    ) -> Key {
        let mut requests: Vec<_> = values
            .iter()
            .map(|ValueRequest { query, globs }| (Query::from_query(query, |s| s), globs))
            .collect();
        requests.sort_unstable();
        let EngineSnapshot {
            fingerprint,
            inventory,
            files,
            links,
            directories,
            uncaptured,
            label: _,
            revision: _,
        } = snapshot;
        // The fingerprint uses NUL separators. Include length-framed inputs too:
        // file text itself may contain those separators.
        let content = (
            fingerprint,
            inventory,
            files,
            links,
            directories,
            uncaptured,
        );
        let inputs = (FORMAT, crate::BUILD_ID, content, project, plan, requests);
        let hash = postcard::to_io(&inputs, Sha256::new()).expect("hashing a reading key");
        Key(hex::encode(hash.finalize()))
    }
}
