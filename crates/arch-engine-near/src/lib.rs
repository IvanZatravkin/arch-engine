//! Ranking over captured text. The host supplies the model and vector store.

use arch_engine_types::graph::rank::Passages;

#[cfg(feature = "meaning")]
mod model;
#[cfg(feature = "meaning")]
mod pieces;
mod rank;
#[cfg(test)]
mod tests;
mod words;

#[cfg(feature = "meaning")]
pub use model::open_model;
pub use rank::ranker;

// @topic search-ranking
pub struct Piece {
    pub ids: Vec<u32>,
    pub key: [u8; 16],
    pub line: u32,
}

// @topic search-ranking
pub type Vector = [i8; 768];

// @topic search-ranking
pub trait Encoder: Sync {
    fn pieces(&self, item: &Passages<'_>) -> Vec<Piece>;
    fn encode(&self, piece: &Piece) -> Result<Vec<f32>, String>;
}

// @topic search-ranking
pub trait Vectors {
    /// One result per key, in request order.
    fn get(&self, keys: &[[u8; 16]]) -> Vec<Option<Vector>>;
    fn add(&self, new: &[([u8; 16], Vector)]);
    /// Hold the guard for the duration of a large encoding run.
    fn turn(&self) -> Box<dyn std::any::Any>;
}
