/** Purpose: Compute neutral module-level doc, line, and declaration-ordering metrics from Rust CSTs. */
import { type RustSyntaxNode } from "../syntax";
import type { RustArchitectureOptions, RustModuleMetrics } from "./support";
/** Computes physical line counts, production line counts, inner docs, and use-after-item metrics for a Rust file. */
export declare const computeModuleMetrics: (root: RustSyntaxNode, source: string, options?: RustArchitectureOptions) => RustModuleMetrics;
