import { type RustSyntaxNode } from "./syntax";
import { type UseEmissionSink, type UseResolutionContext } from "./use-resolution";
/** Collect inline `crate::`, `super::`, `self::`, and crate-qualified paths across all loaded modules. */
export declare const collectInlineUses: (ctx: UseResolutionContext, rootModules: readonly {
    readonly tree: RustSyntaxNode;
    readonly rootId: string;
    readonly filePath: string;
}[], sink: UseEmissionSink) => void;
