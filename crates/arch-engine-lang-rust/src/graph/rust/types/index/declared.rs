//! What a name declared in the repository stands for, block by block.

use super::super::super::uses::scope_chain;
use super::super::ty::ModuleId;
use super::{Def, Index, Place, Space};

impl Space {
    /// A struct is in both spaces: as a value it is the constructor.
    fn fits(self, def: Def) -> bool {
        match self {
            Space::Type => matches!(def, Def::Type(_) | Def::Trait(_) | Def::Alias(_)),
            Space::Value => matches!(def, Def::Function(_) | Def::Constant(_) | Def::Type(_)),
            Space::Macro => matches!(def, Def::Macro(_)),
        }
    }
}

impl<'t> Index<'t> {
    /// What the module declares under `name`, innermost block first.
    pub(in crate::graph::rust::types) fn declared(
        &self,
        module: ModuleId,
        scope: &str,
        name: &str,
        space: Space,
    ) -> Vec<Def> {
        scope_chain(scope)
            .map(|block| self.declared_in(module, block, name, space))
            .find(|found| !found.is_empty())
            .unwrap_or_default()
    }

    /// What one block declares under `name`.
    pub(in crate::graph::rust::types) fn declared_in(
        &self,
        module: ModuleId,
        block: &str,
        name: &str,
        space: Space,
    ) -> Vec<Def> {
        let all = self.declarations.get(&(module, name.to_string()));
        let mut found: Vec<Def> = all
            .into_iter()
            .flatten()
            .filter(|(at, def)| &**at == block && space.fits(*def))
            .filter(|(_, def)| space != Space::Value || !self.only_a_type(*def))
            .map(|(_, def)| *def)
            .collect();
        // A function or constant hides the constructor of a struct with its name.
        if space == Space::Value && found.iter().any(|def| !matches!(def, Def::Type(_))) {
            found.retain(|def| !matches!(def, Def::Type(_)));
        }
        found
    }

    /// An enum, or a struct with named fields: its name is no value.
    fn only_a_type(&self, def: Def) -> bool {
        let Def::Type(id) = def else {
            return false;
        };
        let node = self.types[id].node;
        let body = node.child_by_field_name("body");
        node.kind() != "struct_item"
            || body.is_some_and(|body| body.kind() == "field_declaration_list")
    }

    pub(super) fn declare(&mut self, place: &Place<'t>, name: &str, def: Def) {
        self.declarations
            .entry((place.module, name.to_string()))
            .or_default()
            .push((place.scope.clone(), def));
    }
}
