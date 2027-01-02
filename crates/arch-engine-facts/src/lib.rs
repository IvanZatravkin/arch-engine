//! Captured data and the values read from it: connector facts, runtime records, workspace history,
//! paths, globs, YAML and review data.
//! Zero filesystem I/O, zero subprocesses, zero `tsrs_*` dependencies.

pub mod connectors;
pub mod diagram;
mod format_list;
pub mod glob_set;
pub mod js;
pub mod model;
pub mod review_bundle;
mod review_data;
pub mod runtime;
pub mod util;
pub mod validate;
pub mod workspace;
pub mod yaml;

pub use model::*;
