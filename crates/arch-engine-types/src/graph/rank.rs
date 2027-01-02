//! How a query ranks its rows by a sentence.

// @topic search-ranking
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum By {
    Words,
    Meaning,
}

// @topic search-ranking
pub struct Ask<'a> {
    pub text: &'a str,
    pub by: By,
    pub wait: bool,
}

// @topic search-ranking
pub struct Passages<'a> {
    pub heading: String,
    pub text: Option<&'a str>,
    pub first_line: u32,
}

// @topic search-ranking
pub struct Score {
    pub value: f32,
    pub line: u32,
}

// @topic search-ranking
/// Scores follow the input order. `by` names the method actually used.
pub struct Ranking {
    pub by: By,
    pub scores: Vec<Option<Score>>,
    pub limit: Option<String>,
}

// @topic search-ranking
pub trait Ranker {
    fn source(&self, file: &str) -> Option<&str>;
    fn rank(&self, ask: &Ask<'_>, items: &[Passages<'_>]) -> Ranking;
}
