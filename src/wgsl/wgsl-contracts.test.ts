import { describe, expect, it } from "@jest/globals";
import fs from "node:fs";

import { openEngine } from "../engine";
import { createSnapshot } from "../snapshot";
import { createNagaOnlyWgslParser, type WgslByteSpan, type WgslParser } from "./bridge";
import { wgslFactsKey } from "./facts";
import { wgsl } from "./provider";

const shaderSource = [
  "// 🧭",
  "struct Uniforms {",
  "  mvp: mat4x4<f32>,",
  "  tint: vec4<f32>,",
  "}",
  "struct Particle {",
  "  pos: vec4<f32>,",
  "  vel: vec4<f32>,",
  "}",
  "struct VsIn {",
  "  @location(0) pos: vec3<f32>,",
  "  @builtin(vertex_index) vertex_id: u32,",
  "}",
  "struct VsOut {",
  "  @builtin(position) clip_pos: vec4<f32>,",
  "  @location(0) uv: vec2<f32>,",
  "}",
  "@group(0) @binding(0) var<uniform> u_data: Uniforms;",
  "@group(0) @binding(1) var<storage, read> src_buf: array<Particle>;",
  "@group(0) @binding(2) var<storage, read_write> dst_buf: array<Particle>;",
  "@group(0) @binding(3) var color_tex: texture_2d<f32>;",
  "@group(0) @binding(4) var color_samp: sampler;",
  "@group(0) @binding(5) var out_tex: texture_storage_2d<rgba8unorm, write>;",
  "@group(0) @binding(6) var<storage, read_write> counter: atomic<u32>;",
  "fn sample_tint(tex: texture_2d<f32>, samp: sampler, uv: vec2<f32>) -> vec4<f32> {",
  "  return textureSample(tex, samp, uv) * u_data.tint;",
  "}",
  "fn write_dst(idx: u32, p: Particle) {",
  "  dst_buf[idx] = p;",
  "}",
  "fn accum_dst(idx: u32, delta: vec4<f32>) {",
  "  dst_buf[idx].vel = dst_buf[idx].vel + delta;",
  "}",
  "@vertex",
  "fn vs_main(input: VsIn) -> VsOut {",
  "  var out: VsOut;",
  "  out.clip_pos = u_data.mvp * vec4<f32>(input.pos, 1.0);",
  "  out.uv = vec2<f32>(f32(input.vertex_id), 0.0);",
  "  return out;",
  "}",
  "@fragment",
  "fn fs_main(input: VsOut) -> @location(0) vec4<f32> {",
  "  return sample_tint(color_tex, color_samp, input.uv);",
  "}",
  "@compute @workgroup_size(64)",
  "fn cs_write(@builtin(global_invocation_id) gid: vec3<u32>) {",
  "  if (gid.x >= arrayLength(&dst_buf)) { return; }",
  "  let dims = textureDimensions(out_tex);",
  "  if (gid.x >= dims.x) { return; }",
  "  let p = src_buf[gid.x];",
  "  write_dst(gid.x, p);",
  "  textureStore(out_tex, vec2<i32>(i32(gid.x), 0), p.pos);",
  "}",
  "@compute @workgroup_size(64)",
  "fn cs_rw(@builtin(global_invocation_id) gid: vec3<u32>) {",
  "  accum_dst(gid.x, vec4<f32>(0.0, 1.0, 0.0, 0.0));",
  "}",
  "@compute @workgroup_size(64)",
  "fn cs_atomic() {",
  "  _ = atomicAdd(&counter, 1u);",
  "}",
].join("\n");

const loadNagaParser = (): WgslParser => createNagaOnlyWgslParser(
  fs.readFileSync(`${__dirname}/naga_bridge.wasm`),
  "naga-only-contracts-30.0.2",
);

describe("WGSL Naga IR contracts", () => {
  it("extracts bindings, structs, entry I/O, transitive accesses, and 1-based positions", () => {
    const parser = loadNagaParser();
    const engine = openEngine(
      createSnapshot({ files: { "shaders/contracts.wgsl": shaderSource }, label: "WGSL contracts", source: "memory" }),
      { cache: false, providers: [wgsl({ parser })] },
    );

    const [facts] = engine.facts(wgslFactsKey);
    expect(facts.syntaxCollected).toBe(false);
    expect(facts.files).toHaveLength(1);
    const irOnly = facts.files[0].irOnly;
    expect(irOnly).toBeDefined();
    expect(irOnly?.error).toBeUndefined();

    const bindings = irOnly?.bindings ?? [];
    expect(bindings).toHaveLength(7);
    expect(bindings.map((b) => ({
      name: b.name,
      group: b.group,
      binding: b.binding,
      addressSpace: b.addressSpace,
      storageAccess: b.storageAccess,
      resourceClass: b.resourceClass,
      wgslType: b.wgslType,
      structName: b.structName,
    }))).toEqual([
      { name: "u_data", group: 0, binding: 0, addressSpace: "uniform", storageAccess: null, resourceClass: "uniform-buffer", wgslType: "Uniforms", structName: "Uniforms" },
      { name: "src_buf", group: 0, binding: 1, addressSpace: "storage", storageAccess: "load", resourceClass: "storage-buffer", wgslType: "array<Particle>", structName: null },
      { name: "dst_buf", group: 0, binding: 2, addressSpace: "storage", storageAccess: "load_store", resourceClass: "storage-buffer", wgslType: "array<Particle>", structName: null },
      { name: "color_tex", group: 0, binding: 3, addressSpace: "handle", storageAccess: null, resourceClass: "sampled-texture", wgslType: "texture_2d<f32>", structName: null },
      { name: "color_samp", group: 0, binding: 4, addressSpace: "handle", storageAccess: null, resourceClass: "sampler", wgslType: "sampler", structName: null },
      { name: "out_tex", group: 0, binding: 5, addressSpace: "handle", storageAccess: "store", resourceClass: "storage-texture", wgslType: "texture_storage_2d<rgba8unorm,write>", structName: null },
      { name: "counter", group: 0, binding: 6, addressSpace: "storage", storageAccess: "load_store", resourceClass: "storage-buffer", wgslType: "atomic<u32>", structName: null },
    ]);

    expect(bindings[0].start).toMatchObject({ line: 18 });
    expect(bindings[0].start?.column).toBeGreaterThanOrEqual(1);
    expect(bindings[0].end?.line).toBe(18);
    expect(bindings[0].end?.column).toBeGreaterThan(bindings[0].start?.column ?? 0);
    expect(bindings[1].start?.line).toBe(19);
    const bytes = Buffer.from(shaderSource, "utf-8");
    expect(bytes.subarray(bindings[0].span.start, bindings[0].span.end).toString("utf-8")).toContain("u_data");

    const structs = irOnly?.structs ?? [];
    const uniforms = structs.find((item) => item.name === "Uniforms");
    expect(uniforms?.fields).toEqual([
      { name: "mvp", wgslType: "mat4x4<f32>" },
      { name: "tint", wgslType: "vec4<f32>" },
    ]);
    expect(uniforms?.start?.line).toBe(2);

    const entryPoints = irOnly?.entryPoints ?? [];
    expect(entryPoints.map((ep) => ({ name: ep.name, stage: ep.stage }))).toEqual([
      { name: "vs_main", stage: "vertex" },
      { name: "fs_main", stage: "fragment" },
      { name: "cs_write", stage: "compute" },
      { name: "cs_rw", stage: "compute" },
      { name: "cs_atomic", stage: "compute" },
    ]);

    const vs = entryPoints.find((ep) => ep.name === "vs_main");
    expect(vs?.inputs).toEqual([
      { name: "pos", wgslType: "vec3<f32>", binding: "@location(0)" },
      { name: "vertex_id", wgslType: "u32", binding: "@builtin(vertex_index)" },
    ]);
    expect(vs?.outputs).toEqual([
      { name: "clip_pos", wgslType: "vec4<f32>", binding: "@builtin(position)" },
      { name: "uv", wgslType: "vec2<f32>", binding: "@location(0)" },
    ]);
    expect(vs?.accesses).toEqual([
      { group: 0, binding: 0, name: "u_data", access: "read" },
    ]);

    const fsEntry = entryPoints.find((ep) => ep.name === "fs_main");
    expect(fsEntry?.outputs).toEqual([
      { name: null, wgslType: "vec4<f32>", binding: "@location(0)" },
    ]);
    expect(fsEntry?.accesses).toEqual([
      { group: 0, binding: 0, name: "u_data", access: "read" },
      { group: 0, binding: 3, name: "color_tex", access: "read" },
      { group: 0, binding: 4, name: "color_samp", access: "read" },
    ]);

    const csWrite = entryPoints.find((ep) => ep.name === "cs_write");
    expect(csWrite?.inputs).toEqual([
      { name: "gid", wgslType: "vec3<u32>", binding: "@builtin(global_invocation_id)" },
    ]);
    expect(csWrite?.accesses).toEqual([
      { group: 0, binding: 1, name: "src_buf", access: "read" },
      { group: 0, binding: 2, name: "dst_buf", access: "write" },
      { group: 0, binding: 5, name: "out_tex", access: "write" },
    ]);

    const csRw = entryPoints.find((ep) => ep.name === "cs_rw");
    expect(csRw?.accesses).toEqual([
      { group: 0, binding: 2, name: "dst_buf", access: "read_write" },
    ]);

    const csAtomic = entryPoints.find((ep) => ep.name === "cs_atomic");
    expect(csAtomic?.accesses).toEqual([
      { group: 0, binding: 6, name: "counter", access: "read_write" },
    ]);
  });

  it("fills entry point positions from matching syntax declarations in paired mode", () => {
    const nagaParser = loadNagaParser();
    const mini = "@compute @workgroup_size(1)\nfn main() {}";
    const span: WgslByteSpan = [0, Buffer.byteLength(mini, "utf-8")];
    const paired: WgslParser = {
      key: "paired-entry-span-check",
      syntaxAvailable: true,
      parse(text) {
        const irResult = nagaParser.parse(text);
        return {
          syntax: { aliases: [], types: [], functions: [{ name: "main", stages: ["compute"], span, calls: [], bindings: [] }] },
          ir: irResult.ir,
        };
      },
    };
    const engine = openEngine(
      createSnapshot({ files: { "shaders/mini.wgsl": mini }, label: "WGSL paired span", source: "memory" }),
      { cache: false, providers: [wgsl({ parser: paired })] },
    );
    const [facts] = engine.facts(wgslFactsKey);
    const entry = facts.files[0].entryPoints?.[0];
    expect(entry?.name).toBe("main");
    expect(entry?.start).toEqual({ line: 1, column: 1 });
    expect(entry?.end).toEqual({ line: 2, column: 13 });
  });
});
