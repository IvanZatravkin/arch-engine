//! One result for every call expression.

mod method;
mod path;

use tree_sitter::Node;

use super::super::architecture::callee_name;
use super::super::syntax::{named_children, named_parts};
use super::body::Body;
use super::lookup::{self, Form};
use super::proof::{Asked, Verdict};
use super::ty::{FunctionId, TraitId, Ty, outside};
use super::{Callee, Open, Outcome};

/// What one call turned out to be, and what it returns.
struct Decided {
    outcome: Outcome,
    name: Option<String>,
    detail: Option<String>,
    ty: Ty,
}

impl Decided {
    fn new(outcome: Outcome, name: &str, ty: Ty) -> Self {
        Decided {
            outcome,
            name: Some(name.to_string()),
            detail: None,
            ty,
        }
    }
}

fn open(reason: Open, candidates: Vec<Callee>) -> Outcome {
    Outcome::Open { reason, candidates }
}

fn returned(ty: &Ty) -> Ty {
    match ty {
        Ty::Function(_, result) => (**result).clone(),
        _ => Ty::Unknown,
    }
}

impl<'t> Body<'_, 't> {
    /// Records the one result of a `call_expression`, after those of the calls inside it.
    pub(super) fn call(&mut self, node: Node<'t>) -> Ty {
        if !self.done.insert(node.id()) {
            return Ty::Unknown;
        }
        let function = node.child_by_field_name("function");
        let arguments = node
            .child_by_field_name("arguments")
            .map(named_parts)
            .unwrap_or_default()
            .into_iter()
            .filter(|argument| argument.kind() != "attribute_item")
            .collect::<Vec<_>>();
        if let Some(ty) = self.rewritten_macro(node, function, &arguments) {
            return ty;
        }
        let inner = match function {
            Some(function) if function.kind() == "generic_function" => {
                function.child_by_field_name("function")
            }
            other => other,
        };
        let callee = match function {
            Some(function) if function.kind() == "generic_function" => {
                named_children(function).first().copied()
            }
            other => other,
        };
        let text = callee_name(self.place.src, callee.unwrap_or(node));
        let decided = match inner {
            Some(inner) if inner.kind() == "field_expression" => {
                self.method_call(inner, &arguments)
            }
            Some(inner) if matches!(inner.kind(), "identifier" | "scoped_identifier") => {
                self.path_call(inner, &arguments)
            }
            other => self.value_call(other, &arguments),
        };
        self.record(node, text, decided.name, decided.detail, decided.outcome);
        decided.ty
    }

    /// A readable macro reads as a call in the walked tree; the captured text still has the `!`.
    fn rewritten_macro(
        &mut self,
        node: Node<'t>,
        function: Option<Node<'t>>,
        arguments: &[Node<'t>],
    ) -> Option<Ty> {
        let list = node.child_by_field_name("arguments")?;
        let head = self
            .original
            .text
            .get(function?.start_byte()..list.start_byte())?;
        let written = head.trim_end().strip_suffix('!')?.trim_end();
        for &argument in arguments {
            self.expr(argument);
        }
        let name = written.rsplit("::").next().unwrap_or(written);
        let span = self.original.span(node);
        if !self.macro_ends.contains(&(span.end_line, span.end_column)) {
            let outcome = open(Open::Unresolved, Vec::new());
            self.record(
                node,
                format!("{written}!"),
                Some(name.to_string()),
                None,
                outcome,
            );
        }
        Some(match name {
            "format" => outside("String", Vec::new()),
            _ => Ty::Unknown,
        })
    }

    fn walk_arguments(&mut self, arguments: &[Node<'t>]) -> Vec<Ty> {
        arguments
            .iter()
            .map(|&argument| self.expr(argument))
            .collect()
    }

    fn argument(&mut self, argument: Node<'t>, expected: &[Ty]) -> Ty {
        if argument.kind() == "closure_expression" {
            self.closure(argument, expected)
        } else {
            self.expr(argument)
        }
    }

    pub(super) fn callees(&self, functions: &[FunctionId]) -> Vec<Callee> {
        functions
            .iter()
            .filter_map(|&id| self.index.functions.get(id))
            .map(|function| function.callee.clone())
            .collect()
    }

    pub(super) fn asked<'a>(&'a self, name: &'a str, form: Form) -> Asked<'a, 't> {
        Asked {
            index: self.index,
            names: self.names,
            from: self.place.module,
            name,
            form,
        }
    }

    /// What `on::name` means, or `<on as Trait>::name`.
    pub(super) fn associated(
        &self,
        on: &Ty,
        through: Option<TraitId>,
        name: &str,
        form: Form,
    ) -> Verdict {
        let asked = self.asked(name, form);
        match through {
            Some(id) => asked.through(on, id),
            None => asked.associated(on),
        }
    }

    /// The candidates of an open verdict.
    fn possible(&self, found: &Verdict, name: &str, form: Form) -> Vec<Callee> {
        match found {
            Verdict::Open(all) if !all.is_empty() => self.callees(all),
            _ => self.reachable(name, form),
        }
    }

    fn reachable(&self, name: &str, form: Form) -> Vec<Callee> {
        let found = lookup::candidates(self.index, self.names, self.place.module, name, form);
        self.callees(&found)
    }

    /// A call of anything that is not a name or a method.
    fn value_call(&mut self, function: Option<Node<'t>>, arguments: &[Node<'t>]) -> Decided {
        // `(helper)(x)` and `(*callback)(x)` are calls of the name inside
        let mut inner = function;
        while let Some(node) = inner {
            if !matches!(
                node.kind(),
                "parenthesized_expression" | "reference_expression" | "unary_expression"
            ) {
                break;
            }
            inner = named_parts(node)
                .into_iter()
                .rfind(|child| child.kind() != "mutable_specifier");
        }
        if let Some(named) =
            inner.filter(|node| matches!(node.kind(), "identifier" | "scoped_identifier"))
        {
            return self.path_call(named, arguments);
        }
        let ty = function.map_or(Ty::Unknown, |function| self.expr(function));
        self.walk_arguments(arguments);
        let outcome = if inner.is_some_and(|node| node.kind() == "closure_expression") {
            Outcome::Local
        } else {
            open(Open::Unresolved, Vec::new())
        };
        Decided {
            outcome,
            name: None,
            detail: None,
            ty: returned(&ty),
        }
    }
}
