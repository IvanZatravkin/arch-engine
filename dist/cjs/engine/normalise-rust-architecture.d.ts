/** Purpose: Join Rust syntax facts to declarations, members and owned sites. */
import type { SourceTreeFacts } from "../querying/source-tree-facts";
import { type RustArchitectureFileFacts } from "../rust/architecture/support";
import type { ProviderOutput } from "./store";
/** Add Rust declarations, members, module metrics and owned sites without resolving call targets. */
export declare const addRustArchitecture: (tree: ProviderOutput, facts: readonly RustArchitectureFileFacts[], sourceTree?: SourceTreeFacts) => ProviderOutput;
