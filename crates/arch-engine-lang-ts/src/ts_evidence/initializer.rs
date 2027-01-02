//! What a variable or default export is, for callable and component detection.

use arch_engine_tsrs::TsSession;
use arch_engine_types::{BinaryOpKind, NodeId, SyntaxKind};
use serde_json::{Map, Value};

/// `initializer: "function"` for an arrow, function or class expression; `"call"` with
/// `initializerCallee` set to the callee's source text; `"unknown"` for an expression that could
/// be any of these. Parentheses and type-only wrappers are looked through.
///
/// `valueKind` says what was settled: `"function"` or `"value"` (neither a function nor a class).
/// Without it nobody knows.
pub(super) fn initializer_attrs(
    session: &mut TsSession<'_>,
    declaration: NodeId,
) -> Option<Map<String, Value>> {
    let expr = session.ast().node_variable_initializer(declaration);
    let mut attrs = expr
        .and_then(|expr| expression_attrs(session, expr))
        .unwrap_or_default();
    let name = session.ast().node_declaration_name(declaration)?;
    let kind = if session.read().node_kind(name) == SyntaxKind::Identifier {
        value_kind(session, name, expr)
    } else {
        pattern_kind(session, name)
    };
    if let Some(kind) = kind {
        attrs.insert("valueKind".into(), kind.into());
    }
    (!attrs.is_empty()).then_some(attrs)
}

/// The compiler's type of `typed` decides; `expr`, what the value is written as, settles the rest.
pub(super) fn value_kind(
    session: &mut TsSession<'_>,
    typed: NodeId,
    expr: Option<NodeId>,
) -> Option<&'static str> {
    let ty = session.types().type_at_location(typed);
    let callable = session.types().callability(ty);
    let written = expr.map(|expr| unwrapped(session, expr));
    // A written type can hide the function assigned: `const play: { length: number } = wave`.
    let function = written.is_some_and(|expr| {
        matches!(
            session.read().node_kind(expr),
            SyntaxKind::ArrowFunction
                | SyntaxKind::FunctionExpression
                | SyntaxKind::ClassExpression
        ) || {
            let ty = session.types().type_at_location(expr);
            session.types().callability(ty) == Some(true)
        }
    });
    if function || callable == Some(true) {
        Some("function")
    } else if callable == Some(false) || written.is_some_and(|expr| is_value(session, expr)) {
        Some("value")
    } else {
        None
    }
}

/// The names a destructuring binds, nested patterns included.
fn bound_names(session: &mut TsSession<'_>, pattern: NodeId) -> Vec<NodeId> {
    let mut names = Vec::new();
    for element in session.ast().node_children(pattern) {
        if let Some((_, Some(name), _)) = session.ast().node_binding_element_parts(element) {
            if session.read().node_kind(name) == SyntaxKind::Identifier {
                names.push(name);
            } else {
                names.extend(bound_names(session, name));
            }
        }
    }
    names
}

/// A destructuring is a function if one of its names is, and a value only if all of them are.
fn pattern_kind(session: &mut TsSession<'_>, pattern: NodeId) -> Option<&'static str> {
    let kinds: Vec<_> = bound_names(session, pattern)
        .into_iter()
        .map(|name| value_kind(session, name, None))
        .collect();
    if kinds.contains(&Some("function")) {
        Some("function")
    } else {
        kinds
            .iter()
            .all(|&kind| kind == Some("value"))
            .then_some("value")
    }
}

/// The same for `export default <expression>`, marked `defaultExport`. `None` when it names a
/// declaration, which has its own row, or exports something written as a plain value.
pub(super) fn default_export_attrs(
    session: &mut TsSession<'_>,
    assignment: NodeId,
) -> Option<Map<String, Value>> {
    let expr = session.ast().node_expression(assignment)?;
    let inner = unwrapped(session, expr);
    if session.read().node_kind(inner) == SyntaxKind::Identifier {
        return None;
    }
    let kind = value_kind(session, expr, Some(expr));
    let mut attrs = match expression_attrs(session, expr) {
        Some(attrs) => attrs,
        None if kind == Some("function") => Map::new(),
        None => return None,
    };
    if let Some(kind) = kind {
        attrs.insert("valueKind".into(), kind.into());
    }
    attrs.insert("defaultExport".into(), true.into());
    Some(attrs)
}

pub(super) fn unwrapped(session: &mut TsSession<'_>, mut expr: NodeId) -> NodeId {
    while matches!(
        session.read().node_kind(expr),
        SyntaxKind::ParenthesizedExpression
            | SyntaxKind::AsExpression
            | SyntaxKind::SatisfiesExpression
            | SyntaxKind::NonNullExpression
            | SyntaxKind::TypeAssertionExpression
    ) {
        match session.ast().node_expression(expr) {
            Some(inner) => expr = inner,
            None => break,
        }
    }
    expr
}

fn expression_attrs(session: &mut TsSession<'_>, expr: NodeId) -> Option<Map<String, Value>> {
    let expr = unwrapped(session, expr);
    let mut attrs = Map::new();
    match session.read().node_kind(expr) {
        SyntaxKind::ArrowFunction
        | SyntaxKind::FunctionExpression
        | SyntaxKind::ClassExpression => {
            attrs.insert("initializer".into(), "function".into());
        }
        SyntaxKind::CallExpression => {
            let callee = session.ast().node_expression(expr)?;
            let text = session.read().node_text(callee);
            attrs.insert("initializer".into(), "call".into());
            attrs.insert("initializerCallee".into(), text.into());
        }
        _ if is_value(session, expr) => return None,
        _ => {
            attrs.insert("initializer".into(), "unknown".into());
        }
    }
    Some(attrs)
}

/// An expression that cannot be a function, class or component.
fn is_value(session: &mut TsSession<'_>, expr: NodeId) -> bool {
    let expr = unwrapped(session, expr);
    match session.read().node_kind(expr) {
        SyntaxKind::StringLiteral
        | SyntaxKind::NumericLiteral
        | SyntaxKind::BigIntLiteral
        | SyntaxKind::NoSubstitutionTemplateLiteral
        | SyntaxKind::TemplateExpression
        | SyntaxKind::RegularExpressionLiteral
        | SyntaxKind::TrueKeyword
        | SyntaxKind::FalseKeyword
        | SyntaxKind::NullKeyword
        | SyntaxKind::ObjectLiteralExpression
        | SyntaxKind::ArrayLiteralExpression
        | SyntaxKind::PrefixUnaryExpression
        | SyntaxKind::PostfixUnaryExpression
        | SyntaxKind::TypeOfExpression
        | SyntaxKind::VoidExpression
        | SyntaxKind::DeleteExpression
        | SyntaxKind::JsxElement
        | SyntaxKind::JsxSelfClosingElement
        | SyntaxKind::JsxFragment => true,
        // `new Function(…)` is the one construction that gives a function.
        SyntaxKind::NewExpression => session
            .ast()
            .node_expression(expr)
            .is_some_and(|callee| session.read().node_text(callee) != "Function"),
        SyntaxKind::Identifier => matches!(
            session.read().node_text(expr).as_str(),
            "undefined" | "NaN" | "Infinity"
        ),
        SyntaxKind::ConditionalExpression => session
            .ast()
            .node_conditional_parts(expr)
            .is_some_and(|(_, yes, no)| is_value(session, yes) && is_value(session, no)),
        SyntaxKind::BinaryExpression => {
            let Some((left, operator, right)) = session.ast().node_binary_parts(expr) else {
                return false;
            };
            match operator {
                BinaryOpKind::AmpersandAmpersand
                | BinaryOpKind::BarBar
                | BinaryOpKind::QuestionQuestion => {
                    is_value(session, left) && is_value(session, right)
                }
                BinaryOpKind::Comma | BinaryOpKind::Assignment => is_value(session, right),
                BinaryOpKind::Equals | BinaryOpKind::Other => true,
            }
        }
        _ => false,
    }
}
