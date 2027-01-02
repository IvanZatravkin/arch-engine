//! @feature rust-and-wgsl-analysis

pub mod graph {
    pub mod rust;
}
pub mod rust;

pub use rust::{RawRustComment, RustIdentifier, extract_rust_comments, rust_identifiers};
