//! Evaluate authored queries over a captured fact graph.
//! @feature unified-query-engine-cross-source-queries

mod attach;
mod query;

pub use attach::Unmeasured;
pub use query::{
    BatchCollection, BatchStore, EngineQuery, FileSelection, Follows, QueryError, QueryResult,
    asks_near, batch_collection, file_selections, files_only, imports_only, needs_project,
    referenced_families, requested_families, step_follows,
};
