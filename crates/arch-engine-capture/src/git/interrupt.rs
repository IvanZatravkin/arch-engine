//! The private folder of a staged or working state: readable by its owner only, and removed
//! when SIGINT or SIGTERM ends the process. A hard kill leaves it.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex, Once};
use std::thread;
use std::time::Duration;

use signal_hook::consts::{SIGINT, SIGTERM};
use signal_hook::iterator::Signals;

use super::GitCaptureError;

static INTERRUPTED: LazyLock<Arc<AtomicBool>> = LazyLock::new(Arc::default);
static RUNNING: AtomicUsize = AtomicUsize::new(0);
/// The folders that are ours now. Removing one and dropping its path happen under this lock,
/// so a signal never removes what has since taken its place.
static FOLDERS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

#[derive(Debug)]
pub(super) struct PrivateFolder(PathBuf);

impl PrivateFolder {
    pub(super) fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for PrivateFolder {
    fn drop(&mut self) {
        let mut folders = FOLDERS.lock().expect("folder list");
        // What cannot be removed stays private.
        let _ = std::fs::remove_dir_all(&self.0);
        folders.retain(|folder| *folder != self.0);
    }
}

/// Counts a Git process, which writes into a private folder and must end before it is removed.
pub(super) struct Running;

impl Running {
    pub(super) fn new() -> Self {
        RUNNING.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, Ordering::SeqCst);
    }
}

pub(super) fn interrupted() -> bool {
    INTERRUPTED.load(Ordering::SeqCst)
}

/// Holds a thread still while the signal ends the process.
pub(super) fn wait_for_exit() {
    while interrupted() {
        thread::park();
    }
}

fn remove_on_signal() -> std::io::Result<()> {
    let mut signals = Signals::new([SIGINT, SIGTERM])?;
    for signal in [SIGINT, SIGTERM] {
        // Set inside the handler, so no thread can miss it.
        signal_hook::flag::register(signal, Arc::clone(&INTERRUPTED))?;
    }
    thread::spawn(move || {
        let Some(signal) = signals.forever().next() else {
            return;
        };
        while RUNNING.load(Ordering::SeqCst) > 0 {
            thread::sleep(Duration::from_millis(5));
        }
        // Held until the process ends.
        let folders = FOLDERS.lock().expect("folder list");
        for folder in folders.iter() {
            // What cannot be removed stays private.
            let _ = std::fs::remove_dir_all(folder);
        }
        let _ = signal_hook::low_level::emulate_default_handler(signal);
    });
    Ok(())
}

pub(super) fn private_folder() -> Result<PrivateFolder, GitCaptureError> {
    static HANDLER: Once = Once::new();
    let mut installed = Ok(());
    HANDLER.call_once(|| installed = remove_on_signal());
    installed?;
    let mut builder = tempfile::Builder::new();
    builder.prefix("arch-engine-state-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Applied as the folder is created, whatever the umask.
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    let path = builder.tempdir()?.keep();
    FOLDERS.lock().expect("folder list").push(path.clone());
    Ok(PrivateFolder(path))
}

#[cfg(test)]
mod tests {
    use super::{FOLDERS, private_folder};

    #[test]
    fn a_removed_folder_is_no_longer_removed_on_signal() {
        let folder = private_folder().unwrap();
        let path = folder.path().to_path_buf();
        drop(folder);
        assert!(!path.exists());
        assert!(!FOLDERS.lock().unwrap().contains(&path));
    }
}
