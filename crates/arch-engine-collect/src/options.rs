//! What a caller asks the parsers to load and read.

use arch_engine_facts::WgslConfig;
use arch_engine_types::graph::{ProviderOutput, ValueRequest};
use arch_engine_types::snapshot::EngineSnapshot;
use indexmap::IndexMap;
use std::collections::BTreeSet;
use std::rc::Rc;

// @topic query-engine-evaluation
/// Which optional parsers the command loaded. A language that is present but not enabled gets
/// the unavailable provider.
#[derive(Clone, Debug, Default)]
pub struct EnabledParsers {
    pub rust: bool,
    pub wgsl: bool,
    /// Tree-sitter language ids.
    pub tree_sitter: BTreeSet<String>,
    /// Language id to the reason it could not be loaded.
    pub unavailable: IndexMap<String, String>,
}

/// Returns the TypeScript output for a snapshot, calling the collector only when it holds none.
pub type TypeScriptOutputCache =
    dyn Fn(&EngineSnapshot, &mut dyn FnMut() -> ProviderOutput) -> ProviderOutput;

// @topic query-engine-evaluation
#[derive(Clone, Default)]
pub struct CollectOptions {
    pub parsers: EnabledParsers,
    pub values: Vec<ValueRequest>,
    pub wgsl_config: Option<WgslConfig>,
    pub ts_provider_cache: Option<Rc<TypeScriptOutputCache>>,
}
