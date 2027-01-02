//! arch-engine `rust/{use-tree,uses,use-resolution,call-paths}`: the `use` leaves of every module,
//! and what a path names there, both resolved through the module tree.

mod collect;
mod names;
mod resolve;
mod sites;
mod targets;
mod trees;

use super::syntax::Span;

/// One `use` leaf and what it resolved to.
pub(super) struct UseSite {
    pub file: String,
    pub span: Span,
    pub declaration: (u32, u32),
    pub in_cfg_test: bool,
    pub re_export: bool,
    pub alias: Option<String>,
    pub raw_path: String,
    pub specifier: String,
    /// `local`, `unverified`, `external`, `unresolved` or `unparsed`.
    pub resolution: &'static str,
    pub crate_name: Option<String>,
    pub target_file: Option<String>,
    pub target_name: Option<String>,
}

pub(super) struct UseLimit {
    pub file: String,
    pub line: u32,
    pub detail: String,
}

pub(super) struct Resolved<'c> {
    pub sites: Vec<UseSite>,
    pub limits: Vec<UseLimit>,
    pub modules: Modules<'c>,
}

pub(super) use self::collect::path_segments;
pub(super) use self::names::{DeadEnd, Name, Names};
pub(super) use self::resolve::{Modules, resolve_uses};
pub(super) use self::targets::scope_chain;
