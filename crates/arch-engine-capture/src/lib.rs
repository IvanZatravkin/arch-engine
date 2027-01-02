//! Reads what a query or review is about: Git objects and states, commit history, connector files
//! and input manifests. Nothing here executes what it reads.
//! Zero `tsrs_*` dependencies.

pub mod connectors_host;
pub mod git;
pub mod git_history;
pub mod manifest;
