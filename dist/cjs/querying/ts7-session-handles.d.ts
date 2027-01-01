/** Purpose: Resolve each declaration occurrence once within its owning compiler session. */
import type { Node } from "typescript7/ast";
import type { NodeHandle } from "typescript7/sync";
import type { Ts7Host } from "./ts7-host";
export declare const handleResolver: (current: () => Ts7Host, validate: (node: Node) => void) => (handles: readonly NodeHandle[]) => (handle?: NodeHandle) => Node | undefined;
