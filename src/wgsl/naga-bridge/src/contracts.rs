use std::collections::{BTreeMap, BTreeSet};

use naga::{
    common::wgsl::{TryToWgsl, TypeContext},
    ir::{
        AddressSpace, AtomicFunction, Binding, Block, Expression, Function, GatherMode,
        GlobalVariable, ImageClass, ImageQuery, RayPipelineFunction, RayQueryFunction, SampleLevel,
        ShaderStage, Statement, StorageAccess, Type, TypeInner,
    },
    Handle, Module,
};
use serde::Serialize;

use crate::SpanFact;

#[derive(Serialize)]
pub(crate) struct BindingFact {
    pub(crate) name: Option<String>,
    pub(crate) group: u32,
    pub(crate) binding: u32,
    pub(crate) address_space: &'static str,
    pub(crate) storage_access: Option<&'static str>,
    pub(crate) resource_class: &'static str,
    pub(crate) wgsl_type: String,
    pub(crate) struct_name: Option<String>,
    pub(crate) span: SpanFact,
}

#[derive(Serialize)]
pub(crate) struct StructFieldFact {
    pub(crate) name: String,
    pub(crate) wgsl_type: String,
}

#[derive(Serialize)]
pub(crate) struct StructFact {
    pub(crate) name: String,
    pub(crate) span: SpanFact,
    pub(crate) fields: Vec<StructFieldFact>,
}

#[derive(Serialize)]
pub(crate) struct EntryIoFact {
    pub(crate) name: Option<String>,
    pub(crate) wgsl_type: String,
    pub(crate) binding: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct EntryAccessFact {
    pub(crate) group: u32,
    pub(crate) binding: u32,
    pub(crate) name: Option<String>,
    pub(crate) access: &'static str,
}

#[derive(Serialize)]
pub(crate) struct EntryPointFact {
    pub(crate) name: String,
    pub(crate) stage: &'static str,
    pub(crate) span: SpanFact,
    pub(crate) inputs: Vec<EntryIoFact>,
    pub(crate) outputs: Vec<EntryIoFact>,
    pub(crate) accesses: Vec<EntryAccessFact>,
}

pub(crate) struct ModuleContracts {
    pub(crate) bindings: Vec<BindingFact>,
    pub(crate) structs: Vec<StructFact>,
    pub(crate) entry_points: Vec<EntryPointFact>,
}

struct ModuleTypeContext<'a>(&'a Module);

impl TypeContext for ModuleTypeContext<'_> {
    fn lookup_type(&self, handle: Handle<Type>) -> &Type {
        &self.0.types[handle]
    }

    fn type_name(&self, handle: Handle<Type>) -> &str {
        self.0.types[handle]
            .name
            .as_deref()
            .unwrap_or("{anonymous}")
    }

    fn write_unnamed_struct<W: core::fmt::Write>(
        &self,
        inner: &TypeInner,
        out: &mut W,
    ) -> core::fmt::Result {
        write!(out, "{{unnamed struct {inner:?}}}")
    }

    fn write_override<W: core::fmt::Write>(
        &self,
        handle: Handle<naga::Override>,
        out: &mut W,
    ) -> core::fmt::Result {
        match self.0.overrides[handle].name {
            Some(ref name) => out.write_str(name),
            None => write!(out, "{{override {handle:?}}}"),
        }
    }
}

pub(crate) fn stage_str(stage: ShaderStage) -> &'static str {
    match stage {
        ShaderStage::Vertex => "vertex",
        ShaderStage::Fragment => "fragment",
        ShaderStage::Compute => "compute",
        _ => "other",
    }
}

fn address_space_label(space: AddressSpace) -> &'static str {
    match space {
        AddressSpace::Function => "function",
        AddressSpace::Private => "private",
        AddressSpace::WorkGroup => "workgroup",
        AddressSpace::Uniform => "uniform",
        AddressSpace::Storage { .. } => "storage",
        AddressSpace::Handle => "handle",
        AddressSpace::Immediate => "immediate",
        AddressSpace::TaskPayload => "task_payload",
        AddressSpace::RayPayload => "ray_payload",
        AddressSpace::IncomingRayPayload => "incoming_ray_payload",
    }
}

fn storage_access_label(access: StorageAccess) -> Option<&'static str> {
    if access.contains(StorageAccess::ATOMIC) {
        Some("atomic")
    } else if access.contains(StorageAccess::LOAD | StorageAccess::STORE) {
        Some("load_store")
    } else if access.contains(StorageAccess::STORE) {
        Some("store")
    } else if access.contains(StorageAccess::LOAD) {
        Some("load")
    } else {
        None
    }
}

fn unwrap_binding_array(module: &Module, mut ty: Handle<Type>) -> Handle<Type> {
    while let TypeInner::BindingArray { base, .. } = module.types[ty].inner {
        ty = base;
    }
    ty
}

fn resource_class_of(module: &Module, space: AddressSpace, ty: Handle<Type>) -> &'static str {
    match space {
        AddressSpace::Uniform => "uniform-buffer",
        AddressSpace::Storage { .. } => "storage-buffer",
        AddressSpace::Handle => match module.types[ty].inner {
            TypeInner::Sampler { .. } => "sampler",
            TypeInner::Image {
                class: ImageClass::Storage { .. },
                ..
            } => "storage-texture",
            TypeInner::Image { .. } => "sampled-texture",
            _ => "other",
        },
        _ => "other",
    }
}

fn is_builtin_struct(module: &Module, ty: Handle<Type>) -> bool {
    module
        .special_types
        .predeclared_types
        .values()
        .any(|handle| *handle == ty)
        || Some(ty) == module.special_types.external_texture_params
        || Some(ty) == module.special_types.external_texture_transfer_function
        || Some(ty) == module.special_types.ray_desc
        || Some(ty) == module.special_types.ray_intersection
        || Some(ty) == module.special_types.ray_vertex_return
}

fn format_io_binding(binding: &Binding) -> String {
    match binding {
        Binding::Location { location, .. } => format!("@location({location})"),
        Binding::BuiltIn(builtin) => match builtin.try_to_wgsl() {
            Some(name) => format!("@builtin({name})"),
            None => format!("@builtin({builtin:?})"),
        },
    }
}

fn push_io_type(
    module: &Module,
    type_ctx: &ModuleTypeContext<'_>,
    name: Option<String>,
    ty: Handle<Type>,
    binding: Option<&Binding>,
    out: &mut Vec<EntryIoFact>,
) {
    if let Some(bound) = binding {
        out.push(EntryIoFact {
            name,
            wgsl_type: type_ctx.type_to_string(ty),
            binding: Some(format_io_binding(bound)),
        });
        return;
    }
    if let TypeInner::Struct { ref members, .. } = module.types[ty].inner {
        if members.iter().any(|member| member.binding.is_some()) {
            for member in members {
                out.push(EntryIoFact {
                    name: member.name.clone(),
                    wgsl_type: type_ctx.type_to_string(member.ty),
                    binding: member.binding.as_ref().map(format_io_binding),
                });
            }
            return;
        }
    }
    out.push(EntryIoFact {
        name,
        wgsl_type: type_ctx.type_to_string(ty),
        binding: None,
    });
}

#[derive(Clone, Copy, Default)]
struct AccessFlags {
    read: bool,
    write: bool,
}

impl AccessFlags {
    fn as_str(self) -> Option<&'static str> {
        match (self.read, self.write) {
            (true, true) => Some("read_write"),
            (false, true) => Some("write"),
            (true, false) => Some("read"),
            (false, false) => None,
        }
    }
}

fn resolve_origins(
    func: &Function,
    expr: Handle<Expression>,
    arg_origins: &[BTreeSet<Handle<GlobalVariable>>],
) -> BTreeSet<Handle<GlobalVariable>> {
    fn inner(
        func: &Function,
        expr: Handle<Expression>,
        arg_origins: &[BTreeSet<Handle<GlobalVariable>>],
        seen: &mut BTreeSet<usize>,
        out: &mut BTreeSet<Handle<GlobalVariable>>,
    ) {
        if !seen.insert(expr.index()) {
            return;
        }
        let Ok(node) = func.expressions.try_get(expr) else {
            return;
        };
        match *node {
            Expression::GlobalVariable(gv) => {
                out.insert(gv);
            }
            Expression::FunctionArgument(idx) => {
                if let Some(origins) = arg_origins.get(idx as usize) {
                    out.extend(origins.iter().copied());
                }
            }
            Expression::Access { base, .. } | Expression::AccessIndex { base, .. } => {
                inner(func, base, arg_origins, seen, out);
            }
            _ => {}
        }
    }
    let mut out = BTreeSet::new();
    inner(func, expr, arg_origins, &mut BTreeSet::new(), &mut out);
    out
}

struct AccessCollector<'a> {
    module: &'a Module,
    accesses: BTreeMap<usize, (Handle<GlobalVariable>, AccessFlags)>,
}

impl<'a> AccessCollector<'a> {
    fn new(module: &'a Module) -> Self {
        Self {
            module,
            accesses: BTreeMap::new(),
        }
    }

    fn mark(
        &mut self,
        func: &Function,
        expr: Handle<Expression>,
        arg_origins: &[BTreeSet<Handle<GlobalVariable>>],
        read: bool,
        write: bool,
    ) {
        for gv in resolve_origins(func, expr, arg_origins) {
            let entry = self
                .accesses
                .entry(gv.index())
                .or_insert((gv, AccessFlags::default()));
            entry.1.read |= read;
            entry.1.write |= write;
        }
    }

    fn walk_expr(
        &mut self,
        func: &Function,
        expr_handle: Handle<Expression>,
        arg_origins: &[BTreeSet<Handle<GlobalVariable>>],
        seen: &mut BTreeSet<usize>,
    ) {
        if !seen.insert(expr_handle.index()) {
            return;
        }
        let Ok(expr) = func.expressions.try_get(expr_handle) else {
            return;
        };
        match *expr {
            Expression::Load { pointer } => {
                self.mark(func, pointer, arg_origins, true, false);
                self.walk_expr(func, pointer, arg_origins, seen);
            }
            Expression::ImageLoad {
                image,
                coordinate,
                array_index,
                sample,
                level,
            } => {
                self.mark(func, image, arg_origins, true, false);
                self.walk_expr(func, image, arg_origins, seen);
                self.walk_expr(func, coordinate, arg_origins, seen);
                if let Some(idx) = array_index {
                    self.walk_expr(func, idx, arg_origins, seen);
                }
                if let Some(s) = sample {
                    self.walk_expr(func, s, arg_origins, seen);
                }
                if let Some(l) = level {
                    self.walk_expr(func, l, arg_origins, seen);
                }
            }
            Expression::ImageSample {
                image,
                sampler,
                coordinate,
                array_index,
                offset,
                level,
                depth_ref,
                ..
            } => {
                self.mark(func, image, arg_origins, true, false);
                self.mark(func, sampler, arg_origins, true, false);
                self.walk_expr(func, image, arg_origins, seen);
                self.walk_expr(func, sampler, arg_origins, seen);
                self.walk_expr(func, coordinate, arg_origins, seen);
                if let Some(idx) = array_index {
                    self.walk_expr(func, idx, arg_origins, seen);
                }
                if let Some(off) = offset {
                    self.walk_expr(func, off, arg_origins, seen);
                }
                match level {
                    SampleLevel::Exact(e) | SampleLevel::Bias(e) => {
                        self.walk_expr(func, e, arg_origins, seen);
                    }
                    SampleLevel::Gradient { x, y } => {
                        self.walk_expr(func, x, arg_origins, seen);
                        self.walk_expr(func, y, arg_origins, seen);
                    }
                    SampleLevel::Auto | SampleLevel::Zero => {}
                }
                if let Some(depth) = depth_ref {
                    self.walk_expr(func, depth, arg_origins, seen);
                }
            }
            Expression::ImageQuery { image, query } => {
                self.walk_expr(func, image, arg_origins, seen);
                if let ImageQuery::Size { level: Some(l) } = query {
                    self.walk_expr(func, l, arg_origins, seen);
                }
            }
            Expression::ArrayLength(pointer) => {
                self.walk_expr(func, pointer, arg_origins, seen);
            }
            Expression::Compose { ref components, .. } => {
                for &component in components {
                    self.walk_expr(func, component, arg_origins, seen);
                }
            }
            Expression::Access { base, index } => {
                self.walk_expr(func, base, arg_origins, seen);
                self.walk_expr(func, index, arg_origins, seen);
            }
            Expression::AccessIndex { base, .. } => {
                self.walk_expr(func, base, arg_origins, seen);
            }
            Expression::Splat { value, .. } => {
                self.walk_expr(func, value, arg_origins, seen);
            }
            Expression::Swizzle { vector, .. } => {
                self.walk_expr(func, vector, arg_origins, seen);
            }
            Expression::Unary { expr: inner, .. }
            | Expression::Derivative { expr: inner, .. }
            | Expression::As { expr: inner, .. } => {
                self.walk_expr(func, inner, arg_origins, seen);
            }
            Expression::Binary { left, right, .. } => {
                self.walk_expr(func, left, arg_origins, seen);
                self.walk_expr(func, right, arg_origins, seen);
            }
            Expression::Select {
                condition,
                accept,
                reject,
            } => {
                self.walk_expr(func, condition, arg_origins, seen);
                self.walk_expr(func, accept, arg_origins, seen);
                self.walk_expr(func, reject, arg_origins, seen);
            }
            Expression::Relational { argument, .. } => {
                self.walk_expr(func, argument, arg_origins, seen);
            }
            Expression::Math {
                arg,
                arg1,
                arg2,
                arg3,
                ..
            } => {
                self.walk_expr(func, arg, arg_origins, seen);
                for extra in [arg1, arg2, arg3].into_iter().flatten() {
                    self.walk_expr(func, extra, arg_origins, seen);
                }
            }
            Expression::RayQueryVertexPositions { query, .. }
            | Expression::RayQueryGetIntersection { query, .. } => {
                self.walk_expr(func, query, arg_origins, seen);
            }
            Expression::CooperativeLoad { data, .. } => {
                self.walk_expr(func, data.pointer, arg_origins, seen);
                self.walk_expr(func, data.stride, arg_origins, seen);
            }
            Expression::CooperativeMultiplyAdd { a, b, c } => {
                self.walk_expr(func, a, arg_origins, seen);
                self.walk_expr(func, b, arg_origins, seen);
                self.walk_expr(func, c, arg_origins, seen);
            }
            _ => {}
        }
    }

    fn walk_block(
        &mut self,
        func: &Function,
        block: &Block,
        arg_origins: &[BTreeSet<Handle<GlobalVariable>>],
        seen: &mut BTreeSet<usize>,
        call_stack: &mut Vec<Handle<Function>>,
    ) {
        for stmt in block.iter() {
            match stmt {
                Statement::Emit(range) => {
                    for expr in range.clone() {
                        self.walk_expr(func, expr, arg_origins, seen);
                    }
                }
                Statement::Block(nested) => {
                    self.walk_block(func, nested, arg_origins, seen, call_stack);
                }
                Statement::If {
                    condition,
                    accept,
                    reject,
                } => {
                    self.walk_expr(func, *condition, arg_origins, seen);
                    self.walk_block(func, accept, arg_origins, seen, call_stack);
                    self.walk_block(func, reject, arg_origins, seen, call_stack);
                }
                Statement::Switch { selector, cases } => {
                    self.walk_expr(func, *selector, arg_origins, seen);
                    for case in cases {
                        self.walk_block(func, &case.body, arg_origins, seen, call_stack);
                    }
                }
                Statement::Loop {
                    body,
                    continuing,
                    break_if,
                } => {
                    self.walk_block(func, body, arg_origins, seen, call_stack);
                    self.walk_block(func, continuing, arg_origins, seen, call_stack);
                    if let Some(cond) = break_if {
                        self.walk_expr(func, *cond, arg_origins, seen);
                    }
                }
                Statement::Return { value } => {
                    if let Some(v) = value {
                        self.walk_expr(func, *v, arg_origins, seen);
                    }
                }
                Statement::Store { pointer, value } => {
                    self.mark(func, *pointer, arg_origins, false, true);
                    self.walk_expr(func, *pointer, arg_origins, seen);
                    self.walk_expr(func, *value, arg_origins, seen);
                }
                Statement::ImageStore {
                    image,
                    coordinate,
                    array_index,
                    value,
                } => {
                    self.mark(func, *image, arg_origins, false, true);
                    self.walk_expr(func, *image, arg_origins, seen);
                    self.walk_expr(func, *coordinate, arg_origins, seen);
                    if let Some(idx) = array_index {
                        self.walk_expr(func, *idx, arg_origins, seen);
                    }
                    self.walk_expr(func, *value, arg_origins, seen);
                }
                Statement::Atomic {
                    pointer,
                    fun,
                    value,
                    ..
                } => {
                    self.mark(func, *pointer, arg_origins, true, true);
                    self.walk_expr(func, *pointer, arg_origins, seen);
                    self.walk_expr(func, *value, arg_origins, seen);
                    if let AtomicFunction::Exchange { compare: Some(cmp) } = fun {
                        self.walk_expr(func, *cmp, arg_origins, seen);
                    }
                }
                Statement::ImageAtomic {
                    image,
                    coordinate,
                    array_index,
                    fun,
                    value,
                } => {
                    self.mark(func, *image, arg_origins, true, true);
                    self.walk_expr(func, *image, arg_origins, seen);
                    self.walk_expr(func, *coordinate, arg_origins, seen);
                    if let Some(idx) = array_index {
                        self.walk_expr(func, *idx, arg_origins, seen);
                    }
                    self.walk_expr(func, *value, arg_origins, seen);
                    if let AtomicFunction::Exchange { compare: Some(cmp) } = fun {
                        self.walk_expr(func, *cmp, arg_origins, seen);
                    }
                }
                Statement::WorkGroupUniformLoad { pointer, .. } => {
                    self.walk_expr(func, *pointer, arg_origins, seen);
                }
                Statement::Call {
                    function,
                    arguments,
                    ..
                } => {
                    for &arg in arguments {
                        self.walk_expr(func, arg, arg_origins, seen);
                    }
                    if !call_stack.contains(function) {
                        let callee_origins = arguments
                            .iter()
                            .map(|&arg| resolve_origins(func, arg, arg_origins))
                            .collect::<Vec<_>>();
                        call_stack.push(*function);
                        self.walk_function(
                            &self.module.functions[*function],
                            &callee_origins,
                            call_stack,
                        );
                        call_stack.pop();
                    }
                }
                Statement::RayQuery { query, fun } => {
                    self.walk_expr(func, *query, arg_origins, seen);
                    match *fun {
                        RayQueryFunction::Initialize {
                            acceleration_structure,
                            descriptor,
                        } => {
                            self.mark(func, acceleration_structure, arg_origins, true, false);
                            self.walk_expr(func, acceleration_structure, arg_origins, seen);
                            self.walk_expr(func, descriptor, arg_origins, seen);
                        }
                        RayQueryFunction::GenerateIntersection { hit_t } => {
                            self.walk_expr(func, hit_t, arg_origins, seen);
                        }
                        _ => {}
                    }
                }
                Statement::RayPipelineFunction(RayPipelineFunction::TraceRay {
                    acceleration_structure,
                    descriptor,
                    payload,
                }) => {
                    self.mark(func, *acceleration_structure, arg_origins, true, false);
                    self.walk_expr(func, *acceleration_structure, arg_origins, seen);
                    self.walk_expr(func, *descriptor, arg_origins, seen);
                    self.walk_expr(func, *payload, arg_origins, seen);
                }
                Statement::SubgroupBallot {
                    predicate: Some(pred),
                    ..
                } => {
                    self.walk_expr(func, *pred, arg_origins, seen);
                }
                Statement::SubgroupGather { mode, argument, .. } => {
                    self.walk_expr(func, *argument, arg_origins, seen);
                    match *mode {
                        GatherMode::Broadcast(h)
                        | GatherMode::Shuffle(h)
                        | GatherMode::ShuffleDown(h)
                        | GatherMode::ShuffleUp(h)
                        | GatherMode::ShuffleXor(h)
                        | GatherMode::QuadBroadcast(h) => {
                            self.walk_expr(func, h, arg_origins, seen);
                        }
                        _ => {}
                    }
                }
                Statement::SubgroupCollectiveOperation { argument, .. } => {
                    self.walk_expr(func, *argument, arg_origins, seen);
                }
                Statement::CooperativeStore { target, data } => {
                    self.walk_expr(func, *target, arg_origins, seen);
                    self.walk_expr(func, data.pointer, arg_origins, seen);
                    self.walk_expr(func, data.stride, arg_origins, seen);
                }
                _ => {}
            }
        }
    }

    fn walk_function(
        &mut self,
        func: &Function,
        arg_origins: &[BTreeSet<Handle<GlobalVariable>>],
        call_stack: &mut Vec<Handle<Function>>,
    ) {
        let mut seen = BTreeSet::new();
        self.walk_block(func, &func.body, arg_origins, &mut seen, call_stack);
    }

    fn finish(self) -> Vec<EntryAccessFact> {
        let mut facts = self
            .accesses
            .into_values()
            .filter_map(|(gv_handle, flags)| {
                let access = flags.as_str()?;
                let gv = &self.module.global_variables[gv_handle];
                let rb = gv.binding?;
                Some(EntryAccessFact {
                    group: rb.group,
                    binding: rb.binding,
                    name: gv.name.clone(),
                    access,
                })
            })
            .collect::<Vec<_>>();
        facts.sort_by_key(|item| (item.group, item.binding));
        facts
    }
}

pub(crate) fn extract_contracts(module: &Module) -> ModuleContracts {
    let type_ctx = ModuleTypeContext(module);

    let bindings = module
        .global_variables
        .iter()
        .filter_map(|(handle, var)| {
            let rb = var.binding?;
            let unwrapped_ty = unwrap_binding_array(module, var.ty);
            let struct_name = match module.types[unwrapped_ty].inner {
                TypeInner::Struct { .. } => module.types[unwrapped_ty].name.clone(),
                _ => None,
            };
            let storage_access = match var.space {
                AddressSpace::Storage { access } => storage_access_label(access),
                AddressSpace::Handle => match module.types[unwrapped_ty].inner {
                    TypeInner::Image {
                        class: ImageClass::Storage { access, .. },
                        ..
                    } => storage_access_label(access),
                    _ => None,
                },
                _ => None,
            };
            Some(BindingFact {
                name: var.name.clone(),
                group: rb.group,
                binding: rb.binding,
                address_space: address_space_label(var.space),
                storage_access,
                resource_class: resource_class_of(module, var.space, unwrapped_ty),
                wgsl_type: type_ctx.type_to_string(var.ty),
                struct_name,
                span: module.global_variables.get_span(handle).into(),
            })
        })
        .collect::<Vec<_>>();

    let structs = module
        .types
        .iter()
        .filter_map(|(handle, ty)| {
            if is_builtin_struct(module, handle) {
                return None;
            }
            let TypeInner::Struct { ref members, .. } = ty.inner else {
                return None;
            };
            let name = ty.name.clone()?;
            let fields = members
                .iter()
                .map(|member| StructFieldFact {
                    name: member.name.clone().unwrap_or_default(),
                    wgsl_type: type_ctx.type_to_string(member.ty),
                })
                .collect();
            Some(StructFact {
                name,
                span: module.types.get_span(handle).into(),
                fields,
            })
        })
        .collect::<Vec<_>>();

    let entry_points = module
        .entry_points
        .iter()
        .map(|entry| {
            let mut inputs = Vec::new();
            for arg in &entry.function.arguments {
                push_io_type(
                    module,
                    &type_ctx,
                    arg.name.clone(),
                    arg.ty,
                    arg.binding.as_ref(),
                    &mut inputs,
                );
            }
            let mut outputs = Vec::new();
            if let Some(ref result) = entry.function.result {
                push_io_type(
                    module,
                    &type_ctx,
                    None,
                    result.ty,
                    result.binding.as_ref(),
                    &mut outputs,
                );
            }
            let mut collector = AccessCollector::new(module);
            let empty_args = vec![BTreeSet::new(); entry.function.arguments.len()];
            collector.walk_function(&entry.function, &empty_args, &mut Vec::new());
            EntryPointFact {
                name: entry.name.clone(),
                stage: stage_str(entry.stage),
                // Naga does not retain entry-point declaration spans in IR.
                span: SpanFact { start: 0, end: 0 },
                inputs,
                outputs,
                accesses: collector.finish(),
            }
        })
        .collect::<Vec<_>>();

    ModuleContracts {
        bindings,
        structs,
        entry_points,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHADER: &str = r#"
struct Uniforms {
    mvp: mat4x4<f32>,
    tint: vec4<f32>,
}

struct Particle {
    pos: vec4<f32>,
    vel: vec4<f32>,
}

struct VsIn {
    @location(0) pos: vec3<f32>,
    @builtin(vertex_index) vertex_id: u32,
}

struct VsOut {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

@group(0) @binding(0) var<uniform> u_data: Uniforms;
@group(0) @binding(1) var<storage, read> src_buf: array<Particle>;
@group(0) @binding(2) var<storage, read_write> dst_buf: array<Particle>;
@group(0) @binding(3) var color_tex: texture_2d<f32>;
@group(0) @binding(4) var color_samp: sampler;
@group(0) @binding(5) var out_tex: texture_storage_2d<rgba8unorm, write>;

fn sample_tint(tex: texture_2d<f32>, samp: sampler, uv: vec2<f32>) -> vec4<f32> {
    return textureSample(tex, samp, uv) * u_data.tint;
}

fn write_dst(idx: u32, p: Particle) {
    dst_buf[idx] = p;
}

fn accum_dst(idx: u32, delta: vec4<f32>) {
    dst_buf[idx].vel = dst_buf[idx].vel + delta;
}

@vertex
fn vs_main(input: VsIn) -> VsOut {
    var out: VsOut;
    out.clip_pos = u_data.mvp * vec4<f32>(input.pos, 1.0);
    out.uv = vec2<f32>(f32(input.vertex_id), 0.0);
    return out;
}

@fragment
fn fs_main(input: VsOut) -> @location(0) vec4<f32> {
    return sample_tint(color_tex, color_samp, input.uv);
}

@compute @workgroup_size(64)
fn cs_write(@builtin(global_invocation_id) gid: vec3<u32>) {
    let p = src_buf[gid.x];
    write_dst(gid.x, p);
    textureStore(out_tex, vec2<i32>(i32(gid.x), 0), p.pos);
}

@compute @workgroup_size(64)
fn cs_rw(@builtin(global_invocation_id) gid: vec3<u32>) {
    accum_dst(gid.x, vec4<f32>(0.0, 1.0, 0.0, 0.0));
}
"#;

    #[test]
    fn extracts_bindings_with_classes_types_and_spans() {
        let module = naga::front::wgsl::parse_str(SHADER).unwrap();
        let contracts = extract_contracts(&module);
        assert_eq!(contracts.bindings.len(), 6);

        let u_data = &contracts.bindings[0];
        assert_eq!(u_data.name.as_deref(), Some("u_data"));
        assert_eq!((u_data.group, u_data.binding), (0, 0));
        assert_eq!(u_data.address_space, "uniform");
        assert_eq!(u_data.storage_access, None);
        assert_eq!(u_data.resource_class, "uniform-buffer");
        assert_eq!(u_data.wgsl_type, "Uniforms");
        assert_eq!(u_data.struct_name.as_deref(), Some("Uniforms"));
        assert!(SHADER[u_data.span.start as usize..u_data.span.end as usize].contains("u_data"));

        let src_buf = &contracts.bindings[1];
        assert_eq!(src_buf.address_space, "storage");
        assert_eq!(src_buf.storage_access, Some("load"));
        assert_eq!(src_buf.resource_class, "storage-buffer");
        assert_eq!(src_buf.wgsl_type, "array<Particle>");
        assert_eq!(src_buf.struct_name, None);

        let dst_buf = &contracts.bindings[2];
        assert_eq!(dst_buf.storage_access, Some("load_store"));
        assert_eq!(dst_buf.resource_class, "storage-buffer");

        assert_eq!(contracts.bindings[3].resource_class, "sampled-texture");
        assert_eq!(contracts.bindings[3].wgsl_type, "texture_2d<f32>");
        assert_eq!(contracts.bindings[4].resource_class, "sampler");
        assert_eq!(contracts.bindings[4].wgsl_type, "sampler");
        assert_eq!(contracts.bindings[5].resource_class, "storage-texture");
        assert_eq!(contracts.bindings[5].storage_access, Some("store"));
    }

    #[test]
    fn extracts_structs_fields_and_spans() {
        let module = naga::front::wgsl::parse_str(SHADER).unwrap();
        let contracts = extract_contracts(&module);
        let uniforms = contracts
            .structs
            .iter()
            .find(|s| s.name == "Uniforms")
            .unwrap();
        assert_eq!(uniforms.fields.len(), 2);
        assert_eq!(uniforms.fields[0].name, "mvp");
        assert_eq!(uniforms.fields[0].wgsl_type, "mat4x4<f32>");
        assert_eq!(uniforms.fields[1].name, "tint");
        assert_eq!(uniforms.fields[1].wgsl_type, "vec4<f32>");
        assert!(SHADER[uniforms.span.start as usize..uniforms.span.end as usize]
            .contains("struct Uniforms"));
    }

    #[test]
    fn extracts_entry_points_io_and_transitive_accesses() {
        let module = naga::front::wgsl::parse_str(SHADER).unwrap();
        let contracts = extract_contracts(&module);
        assert_eq!(contracts.entry_points.len(), 4);

        let vs = contracts
            .entry_points
            .iter()
            .find(|e| e.name == "vs_main")
            .unwrap();
        assert_eq!(vs.stage, "vertex");
        assert_eq!(vs.inputs.len(), 2);
        assert_eq!(vs.inputs[0].binding.as_deref(), Some("@location(0)"));
        assert_eq!(
            vs.inputs[1].binding.as_deref(),
            Some("@builtin(vertex_index)")
        );
        assert_eq!(vs.outputs.len(), 2);
        assert_eq!(vs.outputs[0].binding.as_deref(), Some("@builtin(position)"));
        assert_eq!(vs.outputs[1].binding.as_deref(), Some("@location(0)"));
        assert_eq!(vs.accesses.len(), 1);
        assert_eq!(
            (
                vs.accesses[0].group,
                vs.accesses[0].binding,
                vs.accesses[0].access
            ),
            (0, 0, "read")
        );

        let fs = contracts
            .entry_points
            .iter()
            .find(|e| e.name == "fs_main")
            .unwrap();
        assert_eq!(fs.stage, "fragment");
        assert_eq!(fs.outputs.len(), 1);
        assert_eq!(fs.outputs[0].binding.as_deref(), Some("@location(0)"));
        assert_eq!(
            fs.accesses
                .iter()
                .map(|a| (a.binding, a.access))
                .collect::<Vec<_>>(),
            vec![(0, "read"), (3, "read"), (4, "read")]
        );

        let cs_write = contracts
            .entry_points
            .iter()
            .find(|e| e.name == "cs_write")
            .unwrap();
        assert_eq!(cs_write.stage, "compute");
        assert_eq!(
            cs_write.inputs[0].binding.as_deref(),
            Some("@builtin(global_invocation_id)")
        );
        assert_eq!(
            cs_write
                .accesses
                .iter()
                .map(|a| (a.binding, a.access))
                .collect::<Vec<_>>(),
            vec![(1, "read"), (2, "write"), (5, "write")]
        );

        let cs_rw = contracts
            .entry_points
            .iter()
            .find(|e| e.name == "cs_rw")
            .unwrap();
        assert_eq!(
            cs_rw
                .accesses
                .iter()
                .map(|a| (a.binding, a.access))
                .collect::<Vec<_>>(),
            vec![(2, "read_write")]
        );
    }

    #[test]
    fn marks_atomics_as_read_write_and_ignores_size_queries() {
        let source = r#"
@group(0) @binding(0) var<storage, read_write> dst_buf: array<u32>;
@group(0) @binding(1) var out_tex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<storage, read_write> counter: atomic<u32>;

@compute @workgroup_size(1)
fn cs_guarded_write(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= arrayLength(&dst_buf)) { return; }
    let dims = textureDimensions(out_tex);
    if (gid.x >= dims.x) { return; }
    dst_buf[gid.x] = 1u;
    textureStore(out_tex, vec2<i32>(i32(gid.x), 0), vec4<f32>(1.0));
}

@compute @workgroup_size(1)
fn cs_atomic() {
    _ = atomicAdd(&counter, 1u);
}
"#;
        let module = naga::front::wgsl::parse_str(source).unwrap();
        let contracts = extract_contracts(&module);

        let guarded = contracts
            .entry_points
            .iter()
            .find(|e| e.name == "cs_guarded_write")
            .unwrap();
        assert_eq!(
            guarded
                .accesses
                .iter()
                .map(|a| (a.binding, a.access))
                .collect::<Vec<_>>(),
            vec![(0, "write"), (1, "write")]
        );

        let atomic_ep = contracts
            .entry_points
            .iter()
            .find(|e| e.name == "cs_atomic")
            .unwrap();
        assert_eq!(
            atomic_ep
                .accesses
                .iter()
                .map(|a| (a.binding, a.access))
                .collect::<Vec<_>>(),
            vec![(2, "read_write")]
        );
    }
}
