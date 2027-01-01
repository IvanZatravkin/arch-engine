/** Purpose: Isolate recoverable native printer failures to the affected signatures. */
import type { Node } from "typescript7/ast";
import { TypeFormatFlags } from "typescript7/sync";
import { hostForSession, type QuerySession } from "../ts7-session";
import { compactEmptyTuples } from "../ts7-session-semantics";
import { batch } from "./semantics";

export function formatSignatureText(session: QuerySession, nodes: readonly Node[]) {
  const { checker } = hostForSession(session);
  const signatures = session.declarationSignatures(nodes);
  return batch(session, nodes.map((node, i) => ({ node, signature: signatures[i] })), function* ({ node, signature }) {
    if (!signature) return undefined;
    return compactEmptyTuples(yield* checker.signatureToString.gen(
      signature, node, TypeFormatFlags.NoTruncation | TypeFormatFlags.WriteArrowStyleSignature,
    ));
  });
}

export type Formatting = { text: string } | { detail: string };

function read(value: string | undefined, failure: string): Formatting {
  const text = value?.trim();
  if (!text) return { detail: failure };
  // A rest parameter is valid. A standalone ellipsis in a type or the compiler's omitted-count
  // marker loses part of the contract even when the request disabled normal truncation.
  if (/(?:[:|&=]\s*|\bmore\s*)\.\.\.(?=\s*[,;|&)>\]}]|$)|\.\.\.\s+\d+\s+more\b/u.test(text)) {
    return { detail: "Compiler elided part of the signature." };
  }
  return { text };
}

export function formatBatch(
  nodes: readonly Node[], format: (nodes: readonly Node[]) => readonly (string | undefined)[], failure: string,
): Map<Node, Formatting> {
  const result = new Map<Node, Formatting>();
  const render = (group: readonly Node[]): void => {
    if (!group.length) return;
    try {
      const values = format(group);
      for (const [i, node] of group.entries()) result.set(node, read(values[i], failure));
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      if (group.length === 1) result.set(group[0]!, { detail: `${error.name}: ${error.message}` });
      else {
        const mid = group.length >>> 1;
        render(group.slice(0, mid));
        render(group.slice(mid));
      }
    }
  };
  render(nodes);
  return result;
}
