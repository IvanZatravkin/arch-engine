/** Purpose: Resolve each declaration occurrence once within its owning compiler session. */
import type { Node } from "typescript7/ast";
import type { NodeHandle } from "typescript7/sync";
import type { Ts7Host } from "./ts7-host";
import { batched } from "./ts7-session-semantics";

export const handleResolver = (current: () => Ts7Host, validate: (node: Node) => void) => {
  const answers = new Map<string, Map<number, Node | undefined>>();
  const get = (handle: NodeHandle) => answers.get(handle.sourceFileId)?.get(handle.index);
  const has = (sourceFileId: string, index: number) => answers.get(sourceFileId)?.has(index) ?? false;
  return (handles: readonly NodeHandle[]) => {
    const host = current();
    const distinct = new Map<string, Map<number, NodeHandle>>();
    const distinctList: NodeHandle[] = [];
    for (const handle of handles) {
      const { sourceFileId, index } = handle;
      if (has(sourceFileId, index)) continue;
      let inner = distinct.get(sourceFileId);
      if (!inner) {
        inner = new Map<number, NodeHandle>();
        distinct.set(sourceFileId, inner);
      }
      if (!inner.has(index)) {
        inner.set(index, handle);
        distinctList.push(handle);
      }
    }
    // Fetch each unmaterialized library at most once before the rest of its handles.
    const first = new Map<string, NodeHandle>();
    for (const handle of distinctList) first.set(handle.sourceFileId, handle);
    const rest = distinctList.filter((handle) => first.get(handle.sourceFileId) !== handle);
    for (const group of [[...first.values()], rest]) {
      const resolved = batched(host, group, (handle) => handle.resolve.gen());
      for (const [i, node] of resolved.entries()) {
        if (node) validate(node);
        const handle = group[i]!;
        let inner = answers.get(handle.sourceFileId);
        if (!inner) {
          inner = new Map<number, Node | undefined>();
          answers.set(handle.sourceFileId, inner);
        }
        inner.set(handle.index, node);
      }
    }
    return (handle?: NodeHandle) => {
      current();
      return handle ? get(handle) : undefined;
    };
  };
};
