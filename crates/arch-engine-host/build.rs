//! Compiles the hash of the workspace sources into the query command, as the build a batch names.

use std::path::PathBuf;

use arch_engine_build_id as source_hash;

fn main() {
    let dir = std::env::var_os("CARGO_MANIFEST_DIR").expect("set by cargo");
    let root = PathBuf::from(dir).join("../..");
    // A directory is scanned for newer files, added ones included.
    let paths = ["Cargo.toml", "Cargo.lock", "crates"];
    for path in paths {
        println!("cargo::rerun-if-changed={}", root.join(path).display());
    }
    let hash = source_hash::source_hash(&root, &paths).expect("workspace sources are readable");
    println!("cargo::rustc-env=ARCH_ENGINE_SOURCE_SHA256={hash}");
}
