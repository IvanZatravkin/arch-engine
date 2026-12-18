/** Purpose: Turn Rust call-resolution facts into queryable call relations. */
import type { RustCallResolutionFact } from "../rust/call-resolution.js";
import type { Entity, Relation } from "./schema";
/** Appends one relation for each Rust call site, including calls whose path cannot be proven. */
export declare const normaliseRustCalls: (facts: readonly RustCallResolutionFact[], entities: readonly Entity[], relations: Relation[]) => void;
