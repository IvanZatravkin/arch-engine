use std::env;
use std::fs::{self, DirEntry, File, OpenOptions};
use std::hash::{BuildHasher, RandomState};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

// @topic saved-readings
pub struct Folder {
    root: PathBuf,
    dir: PathBuf,
    limit_bytes: u64,
    limit_files: usize,
}

// @topic saved-readings
pub struct Lock {
    _file: File,
}

fn private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(path)?;
    if !path.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("Expected a cache directory"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn entry(dir: &Path, name: &str) -> Option<PathBuf> {
    (Path::new(name).file_name()? == name).then(|| dir.join(name))
}

// @topic saved-readings
/// Where the files of this user are. A relative `XDG_CACHE_HOME` isn't valid and is ignored: it
/// would put them into the folder a program was started in.
pub(crate) fn base() -> Option<PathBuf> {
    let cache = env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| env::home_dir().map(|home| home.join(".cache")))?;
    Some(cache.join("arch-engine"))
}

fn is_temporary(file: &DirEntry) -> bool {
    file.file_name().to_string_lossy().ends_with(".tmp")
}

fn all_files(dir: &Path) -> impl Iterator<Item = DirEntry> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
}

fn files(dir: &Path) -> impl Iterator<Item = DirEntry> {
    all_files(dir)
        .filter(|e| !is_temporary(e) && !e.file_name().to_string_lossy().ends_with(".lock"))
}

fn lock_file(path: &Path) -> io::Result<Lock> {
    let file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    file.lock()?;
    Ok(Lock { _file: file })
}

impl Folder {
    // @topic saved-readings
    pub fn open(root: &str, scope: &str, limit_bytes: u64, limit_files: usize) -> Option<Folder> {
        let mb = env::var("ARCH_ENGINE_CACHE_MB")
            .ok()
            .and_then(|s| s.parse::<u64>().ok());
        if mb == Some(0) {
            return None;
        }
        let bytes = mb
            .filter(|_| root == "readings")
            .map_or(limit_bytes, |n| n.saturating_mul(1 << 20));
        Self::within(&base()?, root, scope, bytes, limit_files)
    }

    // @topic saved-readings
    pub(crate) fn within(
        base: &Path,
        root: &str,
        scope: &str,
        limit_bytes: u64,
        limit_files: usize,
    ) -> Option<Folder> {
        if limit_bytes == 0 || limit_files == 0 {
            return None;
        }
        let root = entry(base, root)?;
        let dir = entry(&root, scope)?;
        private_dir(&root)
            .and_then(|()| private_dir(&dir))
            .map_err(|e| {
                crate::print_error_line(&format!("Cannot open cache: {e}"));
            })
            .ok()?;
        Some(Self {
            root,
            dir,
            limit_bytes,
            limit_files,
        })
    }

    // @topic saved-readings
    pub fn names(&self) -> Vec<String> {
        files(&self.dir)
            .filter_map(|e| e.file_name().into_string().ok())
            .collect()
    }

    // @topic saved-readings
    pub fn read(&self, name: &str) -> Option<Vec<u8>> {
        let path = entry(&self.dir, name)?;
        let meta = path.symlink_metadata().ok()?;
        (meta.is_file() && meta.len() <= self.limit_bytes).then(|| fs::read(path).ok())?
    }

    // @topic saved-readings
    pub fn touch(&self, name: &str) {
        if let Some(path) = entry(&self.dir, name) {
            let _ = File::options()
                .write(true)
                .open(path)
                .and_then(|f| f.set_modified(SystemTime::now()));
        }
    }

    // @topic saved-readings
    pub fn write(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        if name.ends_with(".lock") || name.ends_with(".tmp") {
            return Err("Reserved cache name".into());
        }
        let path = entry(&self.dir, name).ok_or("Invalid cache name")?;
        if bytes.len() as u64 > self.limit_bytes {
            return Err("File exceeds the cache limit".into());
        }
        self.publish(&path, bytes).map_err(|e| e.to_string())
    }

    fn publish(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        // Serialise publication with eviction across scopes. No cleaner can
        // delete a new file based on the age of the file it replaced.
        let _guard = lock_file(&self.root.join("publish.lock"))?;
        let nonce = RandomState::new().hash_one(path);
        let tmp = self.dir.join(format!("{nonce:016x}.tmp"));
        let mut file = File::create_new(&tmp)?;
        let result = file.write_all(bytes);
        drop(file);
        result
            .and_then(|()| fs::rename(&tmp, path))
            .inspect_err(|_| {
                let _ = fs::remove_file(&tmp);
            })?;
        self.trim(path)
    }

    fn trim(&self, saved: &Path) -> io::Result<()> {
        let mut items = Vec::new();
        let mut total = 0;
        for scope in fs::read_dir(&self.root)?.flatten() {
            if !scope.file_type()?.is_dir() {
                continue;
            }
            // Every writer holds the publication lock, so these are from writers that were killed.
            for left in all_files(&scope.path()).filter(is_temporary) {
                let _ = fs::remove_file(left.path());
            }
            for file in files(&scope.path()) {
                let meta = file.metadata()?;
                total += meta.len();
                items.push((meta.modified()?, file.path(), meta.len()));
            }
        }
        let mut count = items.len();
        items.sort_unstable();
        for (_, path, size) in items {
            if count <= self.limit_files && total <= self.limit_bytes {
                break;
            }
            if path == saved {
                continue;
            }
            // A reader can hold its name lock while waiting to publish.
            // Never wait for it while holding the publication lock.
            let lock = File::options()
                .write(true)
                .open(path.with_added_extension("lock"));
            let _guard = match lock {
                Ok(file) if file.try_lock().is_ok() => Some(file),
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                _ => continue,
            };
            if fs::remove_file(path).is_ok() {
                count -= 1;
                total -= size;
            }
        }
        Ok(())
    }

    // @topic saved-readings
    pub fn lock(&self, name: &str) -> Option<Lock> {
        let mut path = entry(&self.dir, name)?;
        if !name.ends_with(".lock") {
            path.add_extension("lock");
        }
        lock_file(&path)
            .map_err(|e| {
                crate::print_error_line(&format!("Cannot lock cache file: {e}"));
            })
            .ok()
    }
}
