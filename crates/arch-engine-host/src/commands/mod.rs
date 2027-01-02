//! The command that the `arch-engine` program shares with a host program.

mod query;

pub use query::{help, run};
