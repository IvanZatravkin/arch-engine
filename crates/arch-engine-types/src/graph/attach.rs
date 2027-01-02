//! Evidence families a query can select or attach, and the join key an extension uses.

// @topic query-engine-evaluation
/// What a row's `joinKey` names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JoinKey {
    /// The id of any entity: a declaration, or a member such as a method or constructor.
    EntityId,
    /// A capture-relative file path.
    File,
}

// @topic query-engine-evaluation
/// One kind of `extension` row a source provides. A source that is absent is reported by name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Family {
    pub kind: &'static str,
    pub provider: &'static str,
    pub key: JoinKey,
    pub link_roles: &'static [&'static str],
}

// @topic query-engine-evaluation
/// How many items an `attach` step could not read, out of all it was given, and why.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AttachCounts {
    pub total: usize,
    pub without_row: usize,
    pub several_rows: usize,
    pub already_set: usize,
    /// Matched a row that lacks the value asked about. Only a reader of one value counts these.
    pub without_value: usize,
    /// Whether the source answered for this family at all.
    pub collected: bool,
}

impl AttachCounts {
    pub fn unmeasured(&self) -> usize {
        self.without_row + self.several_rows + self.already_set + self.without_value
    }

    /// The reasons that occur, in words.
    pub fn reasons(&self) -> String {
        [
            (self.without_row, "without a row"),
            (self.several_rows, "with several rows"),
            (self.already_set, "with a value already set"),
            (self.without_value, "with a row but no value"),
        ]
        .into_iter()
        .filter(|(count, _)| *count > 0)
        .map(|(count, why)| format!("{count} {why}"))
        .collect::<Vec<_>>()
        .join(", ")
    }
}
