//! Runs the compiler and the parsers over one captured snapshot and returns their provider outputs.
//! Zero filesystem I/O, zero subprocesses, zero `tsrs_*` dependencies.

pub mod hunks;
pub mod options;
pub mod providers;
pub mod ts_scope;
mod wgsl_compose;

pub use wgsl_compose::composed_wgsl_provider;
