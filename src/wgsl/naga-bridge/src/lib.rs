use std::alloc::{alloc, dealloc, Layout};
use std::collections::BTreeSet;
use std::ptr;
use std::sync::atomic::{AtomicPtr, AtomicU32, Ordering};

use naga::{
    ir::{Block, Expression, Function, Statement},
    Handle, Span,
};
use serde::Serialize;

mod contracts;
mod equivalence;
mod wesl_compile;

const NAGA_VERSION: &str = "30.0.2";
const HELPER_EQUIVALENCE_OUTPUT_BUDGET: usize = 16 * 1024 * 1024;

#[derive(Serialize)]
pub(crate) struct SpanFact {
    pub(crate) start: u32,
    pub(crate) end: u32,
}

impl From<Span> for SpanFact {
    fn from(span: Span) -> Self {
        match span.to_range() {
            Some(range) => Self {
                start: range.start as u32,
                end: range.end as u32,
            },
            None => Self { start: 0, end: 0 },
        }
    }
}

#[derive(Serialize)]
struct FunctionFact {
    name: Option<String>,
    span: SpanFact,
    stage: Option<&'static str>,
    location_derived: bool,
    is_trivial: bool,
    calls: Vec<CallFact>,
    canonical_kind: &'static str,
    canonical_version: &'static str,
    canonical_certainty: &'static str,
    canonical_form: String,
    helper_equivalence_version: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    helper_equivalence_form: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    helper_equivalence_error: Option<String>,
}

#[derive(Serialize)]
struct CallFact {
    callee: Option<String>,
    target: Option<String>,
    call_kind: &'static str,
    span: SpanFact,
}

#[derive(Serialize)]
struct ParseSuccess {
    backend: &'static str,
    version: &'static str,
    helper_equivalence_version: &'static str,
    functions: Vec<FunctionFact>,
    bindings: Vec<contracts::BindingFact>,
    structs: Vec<contracts::StructFact>,
    entry_points: Vec<contracts::EntryPointFact>,
}

#[derive(Serialize)]
struct ParseFailure {
    backend: &'static str,
    version: &'static str,
    error: String,
    message: String,
    error_spans: Vec<SpanFact>,
}

fn call_name(source: &str, span: Span) -> Option<String> {
    let text = source.get(span.to_range()?)?.trim_start();
    let name_end = text
        .char_indices()
        .find_map(|(offset, character)| {
            (character != '_' && !unicode_ident::is_xid_continue(character)).then_some(offset)
        })
        .unwrap_or(text.len());
    if name_end == 0 {
        return None;
    }
    let name = &text[..name_end];
    let mut tail = text[name_end..].trim_start();
    if tail.starts_with('<') {
        let mut depth = 0;
        let close = tail.char_indices().find_map(|(offset, character)| {
            match character {
                '<' => depth += 1,
                '>' => depth -= 1,
                _ => {}
            }
            (depth == 0).then_some(offset + character.len_utf8())
        })?;
        tail = tail[close..].trim_start();
    }
    (tail.is_empty() || tail.starts_with('(')).then(|| name.to_owned())
}

fn add_call(
    source: &str,
    span: Span,
    call_kind: &'static str,
    target: Option<String>,
    output: &mut Vec<CallFact>,
) {
    output.push(CallFact {
        callee: call_name(source, span),
        target,
        call_kind,
        span: span.into(),
    });
}

fn calls_in_block(block: &Block, module: &naga::Module, source: &str, output: &mut Vec<CallFact>) {
    for (statement, span) in block.span_iter() {
        match statement {
            Statement::Call { function, .. } => add_call(
                source,
                *span,
                "user",
                module.functions[*function].name.clone(),
                output,
            ),
            Statement::Block(nested) => calls_in_block(nested, module, source, output),
            Statement::If { accept, reject, .. } => {
                calls_in_block(accept, module, source, output);
                calls_in_block(reject, module, source, output);
            }
            Statement::Switch { cases, .. } => {
                for case in cases {
                    calls_in_block(&case.body, module, source, output);
                }
            }
            Statement::Loop {
                body, continuing, ..
            } => {
                calls_in_block(body, module, source, output);
                calls_in_block(continuing, module, source, output);
            }
            Statement::ControlBarrier(_)
            | Statement::MemoryBarrier(_)
            | Statement::ImageStore { .. }
            | Statement::Atomic { .. }
            | Statement::ImageAtomic { .. }
            | Statement::WorkGroupUniformLoad { .. }
            | Statement::RayQuery { .. }
            | Statement::RayPipelineFunction(_)
            | Statement::SubgroupBallot { .. }
            | Statement::SubgroupGather { .. }
            | Statement::SubgroupCollectiveOperation { .. } => {
                add_call(source, *span, "builtin", None, output);
            }
            _ => {}
        }
    }
}

fn call_kind(expression: &naga::Expression) -> Option<&'static str> {
    use naga::Expression;
    match expression {
        Expression::Compose { .. }
        | Expression::Splat { .. }
        | Expression::ZeroValue(_)
        | Expression::As { .. } => Some("constructor"),
        Expression::Select { .. }
        | Expression::ImageSample { .. }
        | Expression::ImageLoad { .. }
        | Expression::ImageQuery { .. }
        | Expression::Derivative { .. }
        | Expression::Relational { .. }
        | Expression::Math { .. }
        | Expression::ArrayLength(_)
        | Expression::RayQueryVertexPositions { .. }
        | Expression::RayQueryProceedResult
        | Expression::RayQueryGetIntersection { .. }
        | Expression::SubgroupBallotResult
        | Expression::SubgroupOperationResult { .. }
        | Expression::WorkGroupUniformLoadResult { .. }
        | Expression::CooperativeLoad { .. }
        | Expression::CooperativeMultiplyAdd { .. } => Some("builtin"),
        _ => None,
    }
}

fn calls_in_function(function: &Function, module: &naga::Module, source: &str) -> Vec<CallFact> {
    let mut calls = Vec::new();
    calls_in_block(&function.body, module, source, &mut calls);
    for (handle, expression) in function.expressions.iter() {
        let Some(kind) = call_kind(expression) else {
            continue;
        };
        let span = function.expressions.get_span(handle);
        if !span.is_defined() {
            calls.push(CallFact {
                callee: None,
                target: None,
                call_kind: "unknown",
                span: span.into(),
            });
        } else if call_name(source, span).is_some() {
            add_call(source, span, kind, None, &mut calls);
        } else {
            calls.push(CallFact {
                callee: None,
                target: None,
                call_kind: "unknown",
                span: span.into(),
            });
        }
    }
    calls.sort_by_key(|call| (call.span.start, call.span.end, call.call_kind));
    calls.dedup_by(|left, right| {
        left.span.start == right.span.start && left.span.end == right.span.end
    });
    calls
}

fn is_function_trivial(function: &Function) -> bool {
    let mut non_emit = Vec::new();
    flatten_non_emit_statements(&function.body, &mut non_emit);
    if non_emit.is_empty() {
        return true;
    }
    if non_emit.len() == 1 {
        return match non_emit[0] {
            Statement::Return { value: None } => true,
            Statement::Return { value: Some(value) } => {
                is_trivial_expr(function, *value, &mut BTreeSet::new())
            }
            _ => false,
        };
    }
    if non_emit.len() == 2 {
        if let (
            Statement::Call {
                arguments,
                result: Some(call_result),
                ..
            },
            Statement::Return {
                value: Some(returned),
            },
        ) = (non_emit[0], non_emit[1])
        {
            return *returned == *call_result
                && arguments
                    .iter()
                    .all(|argument| is_trivial_expr(function, *argument, &mut BTreeSet::new()));
        }
    }
    false
}

fn flatten_non_emit_statements<'a>(block: &'a Block, output: &mut Vec<&'a Statement>) {
    for statement in block.iter() {
        match statement {
            Statement::Emit(_) => {}
            Statement::Block(inner) => flatten_non_emit_statements(inner, output),
            other => output.push(other),
        }
    }
}

fn is_trivial_expr(
    function: &Function,
    expression: Handle<Expression>,
    seen: &mut BTreeSet<usize>,
) -> bool {
    if !seen.insert(expression.index()) {
        return true;
    }
    let Ok(node) = function.expressions.try_get(expression) else {
        return false;
    };
    match node {
        Expression::Literal(_)
        | Expression::Constant(_)
        | Expression::Override(_)
        | Expression::ZeroValue(_)
        | Expression::FunctionArgument(_)
        | Expression::GlobalVariable(_) => true,
        Expression::Load { pointer } | Expression::AccessIndex { base: pointer, .. } => {
            is_trivial_expr(function, *pointer, seen)
        }
        Expression::Splat { value, .. } => is_trivial_expr(function, *value, seen),
        Expression::Swizzle { vector, .. } => is_trivial_expr(function, *vector, seen),
        Expression::Compose { components, .. } => components
            .iter()
            .all(|component| is_trivial_expr(function, *component, seen)),
        _ => false,
    }
}

fn normalize_function(function: &Function) -> Function {
    let mut normalized = function.clone();
    normalized.name = None;
    for argument in &mut normalized.arguments {
        argument.name = None;
    }
    for (_, local) in normalized.local_variables.iter_mut() {
        local.name = None;
    }
    normalized.named_expressions.clear();
    normalized
}

fn canonical_form(function: &Function) -> String {
    let normalized = normalize_function(function);
    format!(
        "{{\"kind\":\"naga-ir\",\"version\":\"{NAGA_VERSION}\",\"function\":{}}}",
        serde_json::to_string(&normalized).expect("Naga function IR must serialize to JSON")
    )
}

fn helper_fields(
    module: &naga::Module,
    function: &Function,
    budget: &mut usize,
) -> (Option<String>, Option<String>) {
    match equivalence::helper_form(module, function, budget) {
        Ok(form) => (Some(form), None),
        Err(error) => (None, Some(error)),
    }
}

fn parse(source: &str) -> String {
    parse_with_helper_budget(source, HELPER_EQUIVALENCE_OUTPUT_BUDGET)
}

fn parse_with_helper_budget(source: &str, mut helper_budget: usize) -> String {
    match naga::front::wgsl::parse_str(source) {
        Ok(module) => {
            let mut functions = module
                .functions
                .iter()
                .map(|(handle, function)| {
                    let calls = calls_in_function(function, &module, source);
                    let (helper_equivalence_form, helper_equivalence_error) =
                        helper_fields(&module, function, &mut helper_budget);
                    FunctionFact {
                        name: function.name.clone(),
                        span: module.functions.get_span(handle).into(),
                        stage: None,
                        location_derived: false,
                        is_trivial: is_function_trivial(function),
                        calls,
                        canonical_kind: "naga-ir",
                        canonical_version: NAGA_VERSION,
                        canonical_certainty: "structural (IR)",
                        canonical_form: canonical_form(function),
                        helper_equivalence_version: equivalence::VERSION,
                        helper_equivalence_form,
                        helper_equivalence_error,
                    }
                })
                .collect::<Vec<_>>();
            functions.extend(module.entry_points.iter().map(|entry| {
                let calls = calls_in_function(&entry.function, &module, source);
                let (helper_equivalence_form, helper_equivalence_error) =
                    helper_fields(&module, &entry.function, &mut helper_budget);
                FunctionFact {
                    name: Some(entry.name.clone()),
                    // Naga does not retain an entry-point declaration span in its IR.
                    span: SpanFact { start: 0, end: 0 },
                    stage: Some(contracts::stage_str(entry.stage)),
                    location_derived: true,
                    is_trivial: is_function_trivial(&entry.function),
                    calls,
                    canonical_kind: "naga-ir",
                    canonical_version: NAGA_VERSION,
                    canonical_certainty: "structural (IR)",
                    canonical_form: canonical_form(&entry.function),
                    helper_equivalence_version: equivalence::VERSION,
                    helper_equivalence_form,
                    helper_equivalence_error,
                }
            }));
            let extracted = contracts::extract_contracts(&module);
            serde_json::to_string(&ParseSuccess {
                backend: "naga-ir",
                version: NAGA_VERSION,
                helper_equivalence_version: equivalence::VERSION,
                functions,
                bindings: extracted.bindings,
                structs: extracted.structs,
                entry_points: extracted.entry_points,
            })
            .unwrap_or_else(|error| {
                format!(
                    "{{\"error\":{}}}",
                    serde_json::to_string(&error.to_string()).unwrap()
                )
            })
        }
        Err(error) => serde_json::to_string(&ParseFailure {
            backend: "naga-ir",
            version: NAGA_VERSION,
            error: error.emit_to_string(source),
            message: error.to_string(),
            error_spans: error
                .labels()
                .filter_map(|(span, _)| {
                    span.to_range().map(|range| SpanFact {
                        start: range.start as u32,
                        end: range.end as u32,
                    })
                })
                .collect(),
        })
        .unwrap_or_else(|_| "{\"error\":\"WGSL parse failed\"}".to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_function_and_nested_call_byte_spans() {
        let source = "// 🧭 before declarations\n@compute @workgroup_size(1) fn main() { if true { helper(); } }\nfn helper() {}";
        let module = naga::front::wgsl::parse_str(source).unwrap();
        let (handle, helper) = module.functions.iter().next().unwrap();
        let span = module.functions.get_span(handle);
        assert_eq!(helper.name.as_deref(), Some("helper"));
        assert_eq!(&source[span.to_range().unwrap()], "fn helper() {}");

        let mut calls = Vec::new();
        calls_in_block(
            &module.entry_points[0].function.body,
            &module,
            source,
            &mut calls,
        );
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].callee.as_deref(), Some("helper"));
        assert_eq!(
            &source[calls[0].span.start as usize..calls[0].span.end as usize],
            "helper()"
        );
        assert_eq!(module.functions[handle].name.as_deref(), Some("helper"));
    }

    #[test]
    fn serializes_bare_parse_error_and_utf8_byte_span() {
        let source = "// 🧭\nfn broken() -> u32 { return no_such_symbol; }";
        let output: serde_json::Value = serde_json::from_str(&parse(source)).unwrap();
        let identifier = "no_such_symbol";
        let start = source.find(identifier).unwrap();

        assert_eq!(
            output["message"],
            "no definition in scope for identifier: `no_such_symbol`"
        );
        assert_eq!(
            output["error_spans"],
            serde_json::json!([{ "start": start, "end": start + identifier.len() }])
        );
    }

    #[test]
    fn marks_entry_point_locations_as_derived() {
        let source = "@compute @workgroup_size(1) fn main() {}";
        let output: serde_json::Value = serde_json::from_str(&parse(source)).unwrap();
        let entry = output["functions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["stage"] == "compute")
            .unwrap();
        assert_eq!(entry["location_derived"], true);
        assert_eq!(entry["span"], serde_json::json!({ "start": 0, "end": 0 }));
    }

    #[test]
    fn reads_unicode_function_names_from_call_spans() {
        let source = "fn café() {}\nfn main() { café(); }";
        let module = naga::front::wgsl::parse_str(source).unwrap();
        let (_, main) = module
            .functions
            .iter()
            .find(|(_, function)| function.name.as_deref() == Some("main"))
            .unwrap();
        let mut calls = Vec::new();
        calls_in_block(&main.body, &module, source, &mut calls);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].callee.as_deref(), Some("café"));
        assert_eq!(calls[0].target.as_deref(), Some("café"));
    }

    #[test]
    fn canonical_ir_ignores_function_and_parameter_names_but_keeps_operations() {
        let canonical = |source: &str| {
            let output: serde_json::Value = serde_json::from_str(&parse(source)).unwrap();
            output["functions"][0]["canonical_form"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let add = canonical("fn first(value: f32) -> f32 { return value + 2.0; }");
        let renamed = canonical("fn renamed(input: f32) -> f32 { return input + 2.0; }");
        let multiply = canonical("fn renamed(input: f32) -> f32 { return input * 2.0; }");
        assert_eq!(add, renamed);
        assert_ne!(add, multiply);
        assert_eq!(
            add,
            r#"{"kind":"naga-ir","version":"30.0.2","function":{"name":null,"arguments":[{"name":null,"ty":0,"binding":null}],"result":{"ty":0,"binding":null},"local_variables":[],"expressions":[{"FunctionArgument":0},{"Literal":{"F32":2.0}},{"Binary":{"op":"Add","left":0,"right":1}}],"named_expressions":{},"body":[{"Emit":{"start":2,"end":3}},{"Return":{"value":2}}],"diagnostic_filter_leaf":null}}"#
        );
    }

    #[test]
    fn helper_equivalence_is_stable_across_module_order_and_tracks_reached_definitions() {
        fn form(source: &str, function_name: &str) -> String {
            let module = naga::front::wgsl::parse_str(source).unwrap();
            let (_, function) = module
                .functions
                .iter()
                .find(|(_, function)| function.name.as_deref() == Some(function_name))
                .unwrap();
            let mut budget = HELPER_EQUIVALENCE_OUTPUT_BUDGET;
            equivalence::helper_form(&module, function, &mut budget).unwrap()
        }

        let cases = [
            (
                "function names and declaration order are incidental",
                "fn twice(x: f32) -> f32 { return x * 2.0; } fn root(x: f32) -> f32 { return twice(x); }",
                "fn entry(input: f32) -> f32 { return dup(input); } fn dup(value: f32) -> f32 { return value * 2.0; }",
                "root",
                "entry",
                true,
            ),
            (
                "a reached callee literal changes the form",
                "fn twice(x: f32) -> f32 { return x * 2.0; } fn root(x: f32) -> f32 { return twice(x); }",
                "fn twice(x: f32) -> f32 { return x * 3.0; } fn root(x: f32) -> f32 { return twice(x); }",
                "root",
                "root",
                false,
            ),
            (
                "a reached constant initializer changes the form",
                "const SCALE: f32 = 2.0; fn root(x: f32) -> f32 { return x * SCALE; }",
                "const SCALE: f32 = 3.0; fn root(x: f32) -> f32 { return x * SCALE; }",
                "root",
                "root",
                false,
            ),
            (
                "unbound globals retain their legacy name identity",
                "var<private> secret: f32; fn root() -> f32 { return secret; }",
                "var<private> hidden: f32; fn root() -> f32 { return hidden; }",
                "root",
                "root",
                false,
            ),
            (
                "unbound global storage space remains semantically distinct",
                "var<private> state: f32; fn root() -> f32 { return state; }",
                "var<workgroup> state: f32; fn root() -> f32 { return state; }",
                "root",
                "root",
                false,
            ),
            (
                "override names retain their legacy identity",
                "override SCALE: f32 = 2.0; fn root(x: f32) -> f32 { return x * SCALE; }",
                "override FACTOR: f32 = 2.0; fn root(x: f32) -> f32 { return x * FACTOR; }",
                "root",
                "root",
                false,
            ),
            (
                "bound globals use binding identity instead of source names",
                "@group(0) @binding(1) var first: texture_2d<f32>; fn root() { let value = textureLoad(first, vec2<i32>(0, 0), 0); }",
                "@group(0) @binding(1) var second: texture_2d<f32>; fn root() { let value = textureLoad(second, vec2<i32>(0, 0), 0); }",
                "root",
                "root",
                true,
            ),
            (
                "empty emits from implicit and explicit splats do not affect the form",
                "fn root(x: vec2<f32>) -> f32 { var y = x * 0.7 + 0.2; y *= 3.0; return y.x - y.y; }",
                "fn root(x: vec2<f32>) -> f32 { var y = x * 0.7 + vec2f(0.2); y = y * 3.0; return y.x - y.y; }",
                "root",
                "root",
                true,
            ),
            (
                "type and member spellings do not affect structure",
                "struct Point { x: f32, } fn root(p: Point) -> f32 { return p.x; }",
                "struct Unused { index: u32, } struct Coord { value: f32, } fn root(p: Coord) -> f32 { return p.value; }",
                "root",
                "root",
                true,
            ),
        ];

        for (label, left, right, left_name, right_name, equal) in cases {
            assert_eq!(
                form(left, left_name) == form(right, right_name),
                equal,
                "{label}"
            );
        }

        let output: serde_json::Value =
            serde_json::from_str(&parse("fn root(x: f32) -> f32 { return x; }")).unwrap();
        assert_eq!(output["helper_equivalence_version"], equivalence::VERSION);
        assert_eq!(
            output["functions"][0]["helper_equivalence_version"],
            equivalence::VERSION
        );
        assert!(output["functions"][0]["helper_equivalence_form"].is_string());
        assert!(output["functions"][0]
            .get("helper_equivalence_error")
            .is_none());
    }

    #[test]
    fn helper_equivalence_output_respects_the_shared_budget() {
        let source = "fn root(value: f32) -> f32 { return value + 1.0; }";
        let output: serde_json::Value =
            serde_json::from_str(&parse_with_helper_budget(source, 0)).unwrap();
        let fact = &output["functions"][0];
        assert_eq!(fact["helper_equivalence_version"], equivalence::VERSION);
        assert!(fact.get("helper_equivalence_form").is_none());
        assert!(fact["helper_equivalence_error"]
            .as_str()
            .unwrap()
            .contains("output budget"));
        assert!(fact["canonical_form"].is_string());
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn allocate(size: u32) -> *mut u8 {
    let size = size.max(1) as usize;
    let layout = Layout::from_size_align(size, 1).expect("valid byte buffer layout");
    // The host pairs each returned pointer with `release` and the same byte length.
    unsafe { alloc(layout) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn release(pointer: *mut u8, size: u32) {
    let layout =
        Layout::from_size_align(size.max(1) as usize, 1).expect("valid byte buffer layout");
    unsafe { dealloc(pointer, layout) };
}

static OUTPUT_POINTER: AtomicPtr<u8> = AtomicPtr::new(ptr::null_mut());
static OUTPUT_LENGTH: AtomicU32 = AtomicU32::new(0);

#[unsafe(no_mangle)]
pub unsafe extern "C" fn parse_wgsl(pointer: *const u8, length: u32) {
    let source = unsafe { std::slice::from_raw_parts(pointer, length as usize) };
    let output = match std::str::from_utf8(source) {
        Ok(text) => parse(text),
        Err(error) => {
            let message = format!("WGSL input is not UTF-8: {error}");
            serde_json::to_string(&ParseFailure {
                backend: "naga-ir",
                version: NAGA_VERSION,
                error: message.clone(),
                message,
                error_spans: Vec::new(),
            })
            .unwrap()
        }
    };
    write_output(output);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn compile_wesl(pointer: *const u8, length: u32) {
    let input = unsafe { std::slice::from_raw_parts(pointer, length as usize) };
    write_output(wesl_compile::compile(input));
}

fn write_output(output: String) {
    let output = output.into_bytes().into_boxed_slice();
    let length = output.len() as u32;
    let pointer = Box::into_raw(output) as *mut u8;
    // Calls are synchronous; the host copies this buffer before the next parse replaces it.
    let prior_pointer = OUTPUT_POINTER.swap(pointer, Ordering::Relaxed);
    let prior_length = OUTPUT_LENGTH.swap(length, Ordering::Relaxed);
    if !prior_pointer.is_null() {
        let prior = ptr::slice_from_raw_parts_mut(prior_pointer, prior_length as usize);
        unsafe { drop(Box::from_raw(prior)) };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn output_pointer() -> *const u8 {
    // The bridge is a single-threaded, synchronous parser instance.
    OUTPUT_POINTER.load(Ordering::Relaxed)
}

#[unsafe(no_mangle)]
pub extern "C" fn output_length() -> u32 {
    OUTPUT_LENGTH.load(Ordering::Relaxed)
}

#[unsafe(no_mangle)]
pub extern "C" fn clear_output() {
    let pointer = OUTPUT_POINTER.swap(ptr::null_mut(), Ordering::Relaxed);
    let length = OUTPUT_LENGTH.swap(0, Ordering::Relaxed);
    if !pointer.is_null() {
        let output = ptr::slice_from_raw_parts_mut(pointer, length as usize);
        unsafe { drop(Box::from_raw(output)) };
    }
}
