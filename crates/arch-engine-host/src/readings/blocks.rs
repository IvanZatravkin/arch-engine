use std::sync::Arc;

use arch_engine_types::graph::{ProviderOutput, Relations};
use arch_engine_types::{EngineEntity, EngineRelation};
use rayon::prelude::*;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};

use super::key::{FORMAT, Key};
use super::rows::{Field, Table};

const ROWS: usize = 16_384;

#[derive(Serialize, Deserialize, PartialEq)]
struct Header<'a> {
    magic: [u8; 4],
    format: u8,
    build: &'a str,
    key: &'a str,
    length: usize,
    checksum: [u8; 32],
}

fn header<'a>(key: &'a Key, body: &[u8]) -> Header<'a> {
    Header {
        magic: *b"READ",
        format: FORMAT,
        build: crate::BUILD_ID,
        key: &key.0,
        length: body.len(),
        checksum: Sha256::new()
            .chain_update(&key.0)
            .chain_update(body)
            .finalize()
            .into(),
    }
}

#[derive(Serialize, Deserialize)]
struct Block {
    length: usize,
    bytes: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
struct Provider {
    metadata: Block,
    entities: Vec<Block>,
    relations: Vec<Block>,
}

fn serialize<T: Serialize + ?Sized>(value: &T) -> Result<Vec<u8>, String> {
    postcard::to_stdvec(value).map_err(|e| e.to_string())
}

fn compress<T: Serialize + ?Sized>(value: &T) -> Result<Block, String> {
    let raw = serialize(value)?;
    let bytes = zstd::bulk::compress(&raw, 3).map_err(|e| e.to_string())?;
    Ok(Block {
        length: raw.len(),
        bytes,
    })
}

fn chunks<T: Serialize + Sync>(rows: &[T]) -> Result<Vec<Block>, String> {
    rows.par_chunks(ROWS).map(compress).collect()
}

// @topic saved-readings
pub(super) fn encode(key: &Key, code: &[ProviderOutput]) -> Result<Vec<u8>, String> {
    let mut table = Table::default();
    let mut providers = Vec::with_capacity(code.len());
    for output in code {
        let metadata = compress(&output.pack(&mut table))?;
        let entities = output.entities.pack(&mut table);
        let relations = output.relations.pack(&mut table);
        let (entities, relations) = rayon::join(|| chunks(&entities), || chunks(&relations));
        providers.push(Provider {
            metadata,
            entities: entities?,
            relations: relations?,
        });
    }
    let body = serialize(&(chunks(&table.strings)?, providers))?;
    let mut bytes = serialize(&header(key, &body))?;
    bytes.extend_from_slice(&body);
    Ok(bytes)
}

fn deserialize<T: DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    let (value, rest) = postcard::take_from_bytes(bytes).ok()?;
    rest.is_empty().then_some(value)
}

fn expand<T: DeserializeOwned>(block: &Block) -> Option<T> {
    let raw = zstd::bulk::decompress(&block.bytes, block.length).ok()?;
    if raw.len() != block.length {
        return None;
    }
    deserialize(&raw)
}

fn rows<T: Send>(
    blocks: &[Block],
    read: impl Fn(&Block) -> Option<Vec<T>> + Sync,
) -> Option<Vec<T>> {
    let parts: Option<Vec<_>> = blocks.par_iter().map(&read).collect();
    Some(parts?.into_iter().flatten().collect())
}

fn restore<T: Field + Send>(blocks: &[Block], strings: &[String]) -> Option<Vec<T>>
where
    T::Packed: DeserializeOwned,
{
    rows(blocks, |block| {
        Some(Vec::<T>::unpack(expand(block)?, strings))
    })
}

// @topic saved-readings
pub(super) fn decode(key: &Key, bytes: &[u8]) -> Option<Vec<ProviderOutput>> {
    let (saved, body) = postcard::take_from_bytes::<Header<'_>>(bytes).ok()?;
    if saved != header(key, body) {
        return None;
    }
    let (table, providers): (Vec<Block>, Vec<Provider>) = deserialize(body)?;
    let strings = Arc::new(rows::<String>(&table, expand)?);
    providers
        .into_par_iter()
        .map(|provider| {
            let mut output = ProviderOutput::unpack(expand(&provider.metadata)?, &strings);
            output.entities = restore::<EngineEntity>(&provider.entities, &strings)?;
            let strings = strings.clone();
            // The checksum covers even the deferred blocks. Keep the checked
            // bytes in memory so eviction cannot affect a later read.
            output.relations = Relations::later(move || {
                restore::<EngineRelation>(&provider.relations, &strings)
                    .expect("checked relation blocks from this build")
            });
            Some(output)
        })
        .collect()
}
