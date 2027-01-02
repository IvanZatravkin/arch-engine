//! The `paths` and `baseUrl` mappings of every captured configuration, unresolved.

use std::collections::HashSet;

use tsrs_core::CompilerOptions;

use super::posix_resolve;

#[derive(Default)]
pub(super) struct Mappings {
    /// `paths` patterns.
    patterns: HashSet<String>,
    /// `baseUrl` folders, as virtual paths.
    base_urls: HashSet<String>,
}

impl Mappings {
    pub(super) fn record(&mut self, options: &CompilerOptions) {
        if !options.base_url.is_empty() {
            self.base_urls.insert(options.base_url.clone());
        }
        if let Some(paths) = &options.paths {
            self.patterns.extend(paths.keys().cloned());
        }
    }

    /// Whether some mapping could take `specifier` to one of `files`. Nothing is resolved: an
    /// import that matches is only not known to leave the repository.
    pub(super) fn may_map(&self, files: &HashSet<String>, specifier: &str) -> bool {
        if specifier.starts_with('.') || specifier.starts_with('/') {
            return false;
        }
        let matched = self
            .patterns
            .iter()
            .any(|pattern| match pattern.split_once('*') {
                Some((before, after)) => specifier
                    .strip_prefix(before)
                    .is_some_and(|rest| rest.ends_with(after)),
                None => pattern == specifier,
            });
        matched || {
            let first = specifier.split('/').next().unwrap_or(specifier);
            self.base_urls.iter().any(|base| {
                let stem = posix_resolve(base, first);
                files.iter().any(|file| {
                    file.strip_prefix(&stem)
                        .is_some_and(|rest| rest.starts_with(['/', '.']))
                })
            })
        }
    }
}
