//! Rows that may be decoded on first use. A clone shares them.

use std::fmt;
use std::ops::{Deref, DerefMut};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Serialize, Serializer};

use crate::ts_types::EngineRelation;

type Read = Box<dyn FnOnce() -> Vec<EngineRelation> + Send>;

// @topic query-engine-evaluation
#[derive(Clone, Default)]
pub struct Relations(Arc<Lazy>);

struct Lazy {
    rows: OnceLock<Vec<EngineRelation>>,
    read: Mutex<Option<Read>>,
}

impl Default for Lazy {
    fn default() -> Self {
        Self {
            rows: Vec::new().into(),
            read: Mutex::default(),
        }
    }
}

impl Relations {
    // @topic saved-readings
    pub fn later(read: impl FnOnce() -> Vec<EngineRelation> + Send + 'static) -> Self {
        Self(Arc::new(Lazy {
            rows: OnceLock::new(),
            read: Mutex::new(Some(Box::new(read))),
        }))
    }

    // @topic saved-readings
    /// Copies the rows only if another clone still holds them.
    pub fn into_vec(self) -> Vec<EngineRelation> {
        self.rows();
        match Arc::try_unwrap(self.0) {
            Ok(own) => own.rows.into_inner().expect("rows initialized"),
            Err(shared) => shared.rows.get().expect("rows initialized").clone(),
        }
    }

    fn rows(&self) -> &Vec<EngineRelation> {
        self.0.rows.get_or_init(|| {
            let read = self
                .0
                .read
                .lock()
                .expect("reader lock")
                .take()
                .expect("relation reader already consumed");
            read()
        })
    }
}

impl From<Vec<EngineRelation>> for Relations {
    fn from(rows: Vec<EngineRelation>) -> Self {
        Self(Arc::new(Lazy {
            rows: rows.into(),
            read: Mutex::default(),
        }))
    }
}

impl FromIterator<EngineRelation> for Relations {
    fn from_iter<I: IntoIterator<Item = EngineRelation>>(rows: I) -> Self {
        rows.into_iter().collect::<Vec<_>>().into()
    }
}

impl Deref for Relations {
    type Target = Vec<EngineRelation>;
    fn deref(&self) -> &Self::Target {
        self.rows()
    }
}

impl DerefMut for Relations {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.rows();
        if Arc::get_mut(&mut self.0).is_none() {
            *self = self.rows().clone().into();
        }
        Arc::get_mut(&mut self.0)
            .and_then(|own| own.rows.get_mut())
            .expect("rows are read and not shared")
    }
}

impl<'a> IntoIterator for &'a Relations {
    type Item = &'a EngineRelation;
    type IntoIter = std::slice::Iter<'a, EngineRelation>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl Serialize for Relations {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        self.rows().serialize(to)
    }
}

impl fmt::Debug for Relations {
    fn fmt(&self, to: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.rows().fmt(to)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn relations_decode_once_and_share_until_mutated() {
        let reads = Arc::new(AtomicUsize::new(0));
        let counter = reads.clone();
        let row = json!({"kind":"calls","from":"a","to":"b","provider":"rust",
            "location":{"file":"a.rs"},"certainty":"syntax","resolved":true});
        let expected = json!([row]);
        let original = Relations::later(move || {
            counter.fetch_add(1, Ordering::Relaxed);
            vec![serde_json::from_value(row).unwrap()]
        });
        let mut changed = original.clone();
        assert_eq!(reads.load(Ordering::Relaxed), 0);
        assert_eq!(serde_json::to_value(&changed).unwrap(), expected);
        let ptr = original.as_ptr();
        assert_eq!(changed.as_ptr(), ptr);
        changed[0].from = "c".into();
        assert_eq!(changed.into_vec()[0].from, "c");
        assert_eq!(original[0].from, "a");
        let owned = original.into_vec();
        assert_eq!(owned.as_ptr(), ptr);
        assert_eq!(reads.load(Ordering::Relaxed), 1);
    }
}
