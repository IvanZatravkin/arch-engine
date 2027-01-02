//! The `query` command: its arguments, the repository and input files it reads and the answer it
//! prints. The `arch-engine` program and a host program's `query` command both run it.
//! Zero `tsrs_*` dependencies.

use std::io::Write;

use arch_engine_facts::js::node_fs_error_or_display;

pub mod args;
pub mod cache;
pub mod commands;
pub mod inputs;
pub mod near;
pub mod query;
pub mod readings;
pub mod vectors;

// @topic query-engine-evaluation
/// The build of the query engine, the hash of its sources: what its help and a batch name.
pub const BUILD_ID: &str = env!("ARCH_ENGINE_SOURCE_SHA256");

// @topic query-engine-evaluation
/// The version of the engine, for a program that names the engine it was built with.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

// @topic query-engine-evaluation
/// `console.log`: a reader that closed the pipe early is not an error.
pub fn print_line(text: &str) {
    let _ = writeln!(std::io::stdout(), "{text}");
}

// @topic query-engine-evaluation
/// `console.error`: unlike `eprintln!`, a closed stderr does not stop the command.
pub fn print_error_line(text: &str) {
    let _ = writeln!(std::io::stderr(), "{text}");
}

// @topic path-safety-normalization
/// The message Node gives for a failed file system call.
pub fn fs_message(error: &std::io::Error, syscall: &str, path: &str) -> String {
    node_fs_error_or_display(error, syscall, path)
}
