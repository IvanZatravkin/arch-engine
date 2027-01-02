//! Hash of the sources a binary is built from. Build scripts compile it into a binary's identity,
//! and the cache tests compile it to check it, so it depends on `std` and `sha2` only.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

fn collect(path: &Path, files: &mut Vec<PathBuf>) -> io::Result<()> {
    if !fs::metadata(path)?.is_dir() {
        files.push(path.to_path_buf());
        return Ok(());
    }
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let name = entry.file_name();
        // Editor droppings and a crate's own build output are not sources.
        if name.to_string_lossy().starts_with('.') || name == "target" {
            continue;
        }
        collect(&entry.path(), files)?;
    }
    Ok(())
}

/// SHA-256 over the relative name, length and bytes of every file under `paths`, which are
/// everything compiled into the binary, relative to `root`.
pub fn source_hash(root: &Path, paths: &[&str]) -> io::Result<String> {
    let mut files = Vec::new();
    for path in paths {
        collect(&root.join(path), &mut files)?;
    }
    let mut named: Vec<(String, PathBuf)> = files
        .into_iter()
        .map(|file| {
            let relative = file.strip_prefix(root).unwrap_or(&file);
            (relative.to_string_lossy().replace('\\', "/"), file)
        })
        .collect();
    named.sort();
    let mut hash = Sha256::new();
    for (name, file) in named {
        let bytes = fs::read(file)?;
        hash.update(format!("{name}\0{}\0", bytes.len()));
        hash.update(bytes);
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
