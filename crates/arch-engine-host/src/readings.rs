use arch_engine_types::graph::ProviderOutput;
use serde::Serialize;

use crate::cache::Folder;

mod blocks;
mod key;
mod rows;
#[cfg(test)]
mod tests;

pub use key::Key;

// @topic saved-readings
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reading {
    New,
    Stored,
}

// @topic saved-readings
pub fn code(
    key: &Key,
    wider: Option<&Key>,
    collect: impl FnOnce() -> Vec<ProviderOutput>,
) -> (Vec<ProviderOutput>, Reading) {
    let folder = Folder::open("readings", crate::BUILD_ID, 2 << 30, usize::MAX);
    within(folder.as_ref(), key, wider, collect)
}

fn within(
    folder: Option<&Folder>,
    key: &Key,
    wider: Option<&Key>,
    collect: impl FnOnce() -> Vec<ProviderOutput>,
) -> (Vec<ProviderOutput>, Reading) {
    let Some(folder) = folder else {
        return (collect(), Reading::New);
    };
    // Take the lock before looking: a competing collector may just have finished.
    let Some(_lock) = folder.lock(&key.0) else {
        return (collect(), Reading::New);
    };
    for candidate in std::iter::once(key).chain(wider) {
        if let Some(bytes) = folder.read(&candidate.0)
            && let Some(code) = blocks::decode(candidate, &bytes)
        {
            folder.touch(&candidate.0);
            return (code, Reading::Stored);
        }
    }
    let code = collect();
    if let Err(error) = blocks::encode(key, &code).and_then(|bytes| folder.write(&key.0, &bytes)) {
        crate::print_error_line(&format!("Could not save the reading: {error}"));
    }
    (code, Reading::New)
}
