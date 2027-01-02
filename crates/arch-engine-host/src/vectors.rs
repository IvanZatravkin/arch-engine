//! Computed vectors, kept in files by the key of the text they were computed from.
//!
//! A file is a pack: format number, count and SHA-256 of the rest, then the sorted keys,
//! then one vector for each key. Packs are never rewritten, so readers need no lock.

use std::{
    cell::RefCell,
    collections::{BTreeMap, HashMap},
    hash::{BuildHasher, RandomState},
};

use arch_engine_near::{Vector, Vectors};
use sha2::{Digest, Sha256};

use crate::cache::Folder;

const FORMAT: u32 = 1;
const KEY: usize = 16;
const WIDTH: usize = size_of::<Vector>();
const LIMIT_BYTES: u64 = 256 * 1024 * 1024;
const LIMIT_FILES: usize = 2000;

// @topic search-ranking
pub fn open(model: &str) -> Box<dyn Vectors> {
    Box::new(Packs::new(Folder::open(
        "vectors",
        model,
        LIMIT_BYTES,
        LIMIT_FILES,
    )))
}

struct Packs {
    folder: Option<Folder>,
    /// What no file holds: the cache is switched off, or a write failed.
    memory: RefCell<HashMap<[u8; KEY], Vector>>,
}

impl Packs {
    fn new(folder: Option<Folder>) -> Self {
        Self {
            folder,
            memory: RefCell::default(),
        }
    }
}

impl Vectors for Packs {
    fn get(&self, keys: &[[u8; KEY]]) -> Vec<Option<Vector>> {
        let memory = self.memory.borrow();
        let mut found: Vec<_> = keys.iter().map(|key| memory.get(key).copied()).collect();
        let Some(folder) = &self.folder else {
            return found;
        };
        for name in folder.names() {
            if found.iter().all(Option::is_some) {
                break;
            }
            let bytes = folder.read(&name);
            let Some(pack) = bytes.as_deref().and_then(Pack::parse) else {
                continue;
            };
            let mut used = false;
            for (key, slot) in keys.iter().zip(&mut found) {
                if slot.is_none() {
                    *slot = pack.find(key);
                    used |= slot.is_some();
                }
            }
            if used {
                folder.touch(&name);
            }
        }
        found
    }

    fn add(&self, new: &[([u8; KEY], Vector)]) {
        if new.is_empty() {
            return;
        }
        let written = self.folder.as_ref().is_some_and(|folder| {
            // A randomly seeded hasher, so that two processes don't pick the same name.
            let name = format!("{:016x}.vec", RandomState::new().hash_one(new.len()));
            folder.write(&name, &encode(new)).is_ok()
        });
        if !written {
            self.memory.borrow_mut().extend(new.iter().copied());
        }
    }

    fn turn(&self) -> Box<dyn std::any::Any> {
        Box::new(
            self.folder
                .as_ref()
                .and_then(|folder| folder.lock("turn.lock")),
        )
    }
}

fn encode(new: &[([u8; KEY], Vector)]) -> Vec<u8> {
    let sorted: BTreeMap<_, _> = new.iter().map(|(key, vector)| (key, vector)).collect();
    let mut body: Vec<u8> = sorted.keys().copied().flatten().copied().collect();
    body.extend(
        sorted
            .values()
            .copied()
            .flatten()
            .flat_map(|number| number.to_le_bytes()),
    );
    [
        &FORMAT.to_le_bytes()[..],
        &(sorted.len() as u32).to_le_bytes(),
        Sha256::digest(&body).as_slice(),
        &body,
    ]
    .concat()
}

struct Pack<'a> {
    keys: &'a [[u8; KEY]],
    vectors: &'a [u8],
}

impl<'a> Pack<'a> {
    /// None for another format and for a file that is cut short or damaged.
    fn parse(bytes: &'a [u8]) -> Option<Self> {
        let (format, rest) = bytes.split_first_chunk::<4>()?;
        let (count, rest) = rest.split_first_chunk::<4>()?;
        let (checksum, body) = rest.split_first_chunk::<32>()?;
        let count = u32::from_le_bytes(*count) as usize;
        if u32::from_le_bytes(*format) != FORMAT
            || Some(body.len()) != count.checked_mul(KEY + WIDTH)
            || Sha256::digest(body).as_slice() != checksum
        {
            return None;
        }
        let (keys, vectors) = body.split_at(count * KEY);
        Some(Self {
            keys: keys.as_chunks().0,
            vectors,
        })
    }

    fn find(&self, key: &[u8; KEY]) -> Option<Vector> {
        let at = self.keys.binary_search(key).ok()?;
        let bytes = &self.vectors[at * WIDTH..][..WIDTH];
        Some(std::array::from_fn(|i| i8::from_le_bytes([bytes[i]])))
    }
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        path::{Path, PathBuf},
        time::{Duration, SystemTime},
    };

    use super::*;

    fn packs(base: &Path) -> Packs {
        let folder = Folder::within(base, "vectors", "invented", LIMIT_BYTES, LIMIT_FILES);
        Packs::new(Some(folder.expect("temporary folder opens")))
    }

    fn entry(key: u8, value: i8) -> ([u8; KEY], Vector) {
        ([key; KEY], [value; WIDTH])
    }

    fn files(root: &Path) -> Vec<PathBuf> {
        fs::read_dir(root.join("vectors/invented"))
            .expect("folder")
            .map(|file| file.expect("file").path())
            .filter(|path| path.extension().is_some_and(|end| end == "vec"))
            .collect()
    }

    #[test]
    fn saved_vectors_come_back_in_request_order() {
        let root = tempfile::tempdir().expect("folder");
        packs(root.path()).add(&[entry(9, -128), entry(2, 127)]);

        let found = packs(root.path()).get(&[[9; KEY], [5; KEY], [2; KEY]]);

        assert_eq!(found, [Some([-128; WIDTH]), None, Some([127; WIDTH])]);
    }

    #[test]
    fn a_pack_cut_short_or_with_a_wrong_checksum_counts_as_absent() {
        let damages: [fn(&mut Vec<u8>); 2] = [
            |bytes| bytes.truncate(bytes.len() - 1),
            |bytes| *bytes.last_mut().expect("bytes") ^= 1,
        ];
        for damage in damages {
            let root = tempfile::tempdir().expect("folder");
            packs(root.path()).add(&[entry(1, 3)]);
            let file = files(root.path()).remove(0);
            let mut bytes = fs::read(&file).expect("pack");
            damage(&mut bytes);
            fs::write(&file, bytes).expect("damaged pack");

            assert_eq!(packs(root.path()).get(&[[1; KEY]]), [None]);
        }
    }

    #[test]
    fn a_key_in_two_packs_is_answered_once() {
        let root = tempfile::tempdir().expect("folder");
        let store = packs(root.path());
        store.add(&[entry(1, 3)]);
        store.add(&[entry(1, 3), entry(2, 4)]);

        assert_eq!(files(root.path()).len(), 2);
        assert_eq!(
            store.get(&[[1; KEY], [2; KEY]]),
            [Some([3; WIDTH]), Some([4; WIDTH])]
        );
    }

    #[test]
    fn a_switched_off_cache_keeps_vectors_in_memory() {
        let store = Packs::new(None);
        store.add(&[entry(1, 3)]);

        assert_eq!(store.get(&[[1; KEY]]), [Some([3; WIDTH])]);
    }

    #[test]
    fn only_a_pack_with_a_found_key_gets_a_new_time() {
        let root = tempfile::tempdir().expect("folder");
        let store = packs(root.path());
        store.add(&[entry(1, 3)]);
        let used = files(root.path()).remove(0);
        store.add(&[entry(2, 4)]);
        let old = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        for file in files(root.path()) {
            let file = fs::File::options().write(true).open(file).expect("pack");
            file.set_modified(old).expect("time");
        }

        store.get(&[[1; KEY], [7; KEY]]);

        for file in files(root.path()) {
            let time = fs::metadata(&file).and_then(|data| data.modified());
            assert_eq!(time.expect("time") != old, file == used);
        }
    }
}
