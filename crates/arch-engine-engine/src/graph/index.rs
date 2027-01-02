//! How entities are found by id, and the order of relations.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hasher};

use arch_engine_types::graph::Relations;
use arch_engine_types::{EngineEntity, EngineRelation};

/// A hash table of positions in the list of entities, at most half full. It compares ids in that
/// list, so it holds no copy of them.
#[derive(Debug, Default)]
pub(super) struct Ids(Vec<Slot>);

#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    /// Tells most different ids apart without a look at the entity.
    tag: u32,
    /// The position in the list plus one; zero is an empty slot.
    place: u32,
}

fn hash(id: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    hasher.write(id.as_bytes());
    hasher.finish()
}

fn tag(hash: u64) -> u32 {
    (hash >> 32) as u32
}

impl Ids {
    pub(super) fn with_capacity(count: usize) -> Self {
        Self(vec![
            Slot::default();
            (count * 2).next_power_of_two().max(16)
        ])
    }

    /// The first entity of an id wins. `entities` is filled only here.
    pub(super) fn add(&mut self, entities: &mut Vec<EngineEntity>, entity: EngineEntity) {
        if (entities.len() + 1) * 2 > self.0.len() {
            self.grow(entities);
        }
        let hash = hash(&entity.id);
        if let Err(free) = self.search(entities, &entity.id, hash) {
            entities.push(entity);
            self.0[free] = Slot {
                tag: tag(hash),
                place: u32::try_from(entities.len()).expect("entities fit in 32 bits"),
            };
        }
    }

    pub(super) fn find(&self, entities: &[EngineEntity], id: &str) -> Option<usize> {
        if self.0.is_empty() {
            return None;
        }
        self.search(entities, id, hash(id)).ok()
    }

    /// The position of the entity, or the empty slot where the search for it ended.
    fn search(&self, entities: &[EngineEntity], id: &str, hash: u64) -> Result<usize, usize> {
        let mask = self.0.len() - 1;
        let mut at = hash as usize & mask;
        loop {
            let slot = self.0[at];
            if slot.place == 0 {
                return Err(at);
            }
            let place = slot.place as usize - 1;
            if slot.tag == tag(hash) && entities[place].id == id {
                return Ok(place);
            }
            at = (at + 1) & mask;
        }
    }

    fn grow(&mut self, entities: &[EngineEntity]) {
        *self = Self::with_capacity(entities.len() + 1);
        for (place, entity) in (1..).zip(entities) {
            let hash = hash(&entity.id);
            if let Err(free) = self.search(entities, &entity.id, hash) {
                self.0[free] = Slot {
                    tag: tag(hash),
                    place,
                };
            }
        }
    }
}

// Entity-only queries never traverse relations. Keep the providers' vectors intact until
// a reader asks for the stable first-seen order across all providers.
pub(super) fn grouped(batches: Vec<Relations>) -> Vec<EngineRelation> {
    let mut batches = batches.into_iter().map(Relations::into_vec);
    let mut rows = batches.next().unwrap_or_default();
    for batch in batches {
        rows.extend(batch);
    }
    let mut groups: HashMap<&str, usize> = HashMap::new();
    let mut sizes: Vec<usize> = Vec::new();
    let mut places: Vec<usize> = Vec::with_capacity(rows.len());
    let mut last: Option<(&str, usize)> = None;
    for row in &rows {
        let group = match last {
            Some((from, group)) if from == row.from => group,
            _ => *groups.entry(row.from.as_str()).or_insert_with(|| {
                sizes.push(0);
                sizes.len() - 1
            }),
        };
        last = Some((row.from.as_str(), group));
        sizes[group] += 1;
        places.push(group);
    }
    let mut next = sizes;
    let mut start = 0;
    for group in &mut next {
        let size = std::mem::replace(group, start);
        start += size;
    }
    for place in &mut places {
        let group = *place;
        *place = next[group];
        next[group] += 1;
    }
    // Rows that arrive in groups stay where they are; every swap puts one of the others in place.
    for at in 0..rows.len() {
        while places[at] != at {
            let to = places[at];
            rows.swap(at, to);
            places.swap(at, to);
        }
    }
    rows
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_first_entity_of_an_id_is_found_also_beyond_the_planned_count() {
        let entity = |id: usize, name: &str| -> EngineEntity {
            serde_json::from_value(json!({"id": format!("row:{id}"), "kind": "function",
                "provider": "rust", "name": name, "location": {"file": "a.rs"},
                "certainty": "syntax"}))
            .unwrap()
        };
        let mut entities = Vec::new();
        let mut ids = Ids::with_capacity(1);
        for id in 0..100 {
            ids.add(&mut entities, entity(id, "first"));
            ids.add(&mut entities, entity(id / 2, "second"));
        }
        assert_eq!(entities.len(), 100);
        assert!(entities.iter().all(|e| e.name.as_deref() == Some("first")));
        for id in 0..100 {
            assert_eq!(ids.find(&entities, &format!("row:{id}")), Some(id));
        }
        assert_eq!(ids.find(&entities, "row:100"), None);
        assert_eq!(Ids::default().find(&[], "row:0"), None);
    }

    #[test]
    fn relations_are_grouped_by_source_in_first_seen_order() {
        let batch = |rows: &[(&str, &str)]| -> Relations {
            rows.iter()
                .map(|(from, to)| -> EngineRelation {
                    serde_json::from_value(json!({"kind": "calls", "from": from, "to": to,
                        "provider": "rust", "location": {"file": "a.rs"},
                        "certainty": "syntax", "resolved": true}))
                    .unwrap()
                })
                .collect()
        };
        let rows = grouped(vec![
            batch(&[("b", "1"), ("a", "2"), ("a", "3"), ("b", "4")]),
            batch(&[]),
            batch(&[("c", "5"), ("a", "6"), ("b", "7")]),
        ]);
        let order: Vec<_> = rows
            .iter()
            .map(|row| (row.from.as_str(), row.to.as_deref().unwrap()))
            .collect();
        let expected = [
            ("b", "1"),
            ("b", "4"),
            ("b", "7"),
            ("a", "2"),
            ("a", "3"),
            ("a", "6"),
            ("c", "5"),
        ];
        assert_eq!(order, expected);
    }
}
