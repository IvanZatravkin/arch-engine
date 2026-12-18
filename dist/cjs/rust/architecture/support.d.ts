/** Purpose: Collect lexical Rust call, unsafe, lint, type-path, member, initializer and ignored-test facts from captured syntax trees. */
import { type RustSyntaxNode } from "../syntax";
export type RustVisibility = "pub" | "pub(crate)" | "pub(super)" | "pub(self)" | `pub(in ${string})` | "private";
export type RustArchitectureDeclarationKind = "function" | "module" | "trait" | "impl" | "struct" | "union" | "enum" | "type" | "const" | "static";
export interface RustArchitectureOptions {
    readonly rawProdLineCount?: boolean;
    readonly attributeAnchoredSpans?: boolean;
}
export type RustTypeContext = "signature" | "field" | "alias" | "impl" | "trait" | "bound" | "local" | "cast" | "turbofish" | "const" | "static" | "struct-expr" | "pattern";
export type RustVariantKind = "unit" | "tuple" | "struct";
export type RustInitializerKind = "struct" | "array" | "tuple" | "call" | "macro" | "literal" | "path" | "block" | "other";
export type RustLintAttributeKind = "allow" | "expect" | "deny" | "forbid" | "warn";
export interface RustArchitectureSpan {
    readonly filePath: string;
    readonly line: number;
    readonly column: number;
    readonly endLine: number;
    readonly endColumn: number;
}
export interface RustModuleMetrics {
    readonly hasDoc: boolean;
    readonly docHidden?: true;
    readonly lineCount: number;
    readonly prodLineCount: number;
    readonly prodCodeLineCount: number;
    readonly rawProdLineCount?: number;
    readonly hasUseAfterItem: boolean;
    readonly firstUseAfterItemLine?: number;
}
export interface RustArchitectureDeclaration extends RustArchitectureSpan {
    readonly kind: RustArchitectureDeclarationKind;
    readonly identity: string;
    readonly identityLine: number;
    readonly identityColumn: number;
    readonly parentIdentity?: string;
    readonly name: string;
    readonly qualifiedName: string;
    readonly parentQualifiedName?: string;
    readonly exported: boolean;
    readonly visibility: RustVisibility;
    readonly hasDoc: boolean;
    readonly docHidden?: true;
    readonly inCfgTest: boolean;
    readonly modulePath: string;
    readonly modulePathKnown?: boolean;
    readonly signature?: string;
    readonly inline?: boolean;
    readonly typeText?: string;
    readonly hasInitializer?: boolean;
    readonly initializerKind?: RustInitializerKind;
    readonly initializerType?: string;
    readonly valuePath?: string;
}
export interface RustArchitectureMember extends RustArchitectureSpan {
    readonly kind: "field" | "variant";
    readonly identity: string;
    readonly parentIdentity: string;
    readonly parentQualifiedName: string;
    readonly name: string;
    readonly qualifiedName: string;
    readonly visibility?: RustVisibility;
    readonly hasDoc: boolean;
    readonly docHidden?: true;
    readonly inCfgTest: boolean;
    readonly typeText?: string;
    readonly variantKind?: RustVariantKind;
    readonly discriminant?: string;
}
export interface RustArchitectureSite extends RustArchitectureSpan {
    readonly kind: "call" | "unsafe" | "lint-attribute" | "ignored-test" | "type-reference" | "initializer";
    readonly identityLine?: number;
    readonly identityColumn?: number;
    readonly ownerQualifiedName?: string;
    readonly ownerIdentity?: string;
    readonly modulePath?: string;
    readonly callKind?: "function" | "method" | "macro";
    readonly inLoop?: boolean;
    readonly inCfgTest?: boolean;
    readonly enclosingFunction?: string;
    readonly text?: string;
    readonly writtenOperand?: string;
    readonly unsafeKind?: "fn" | "block" | "impl" | "trait";
    readonly attributeKind?: RustLintAttributeKind;
    readonly attributeSpan?: RustArchitectureSpan;
    readonly lintNames?: readonly string[];
    readonly lintName?: string;
    readonly inner?: boolean;
    readonly reason?: string;
    readonly functionName?: string;
    readonly typeContext?: RustTypeContext;
    readonly writtenType?: string;
    readonly isTypeParameter?: boolean;
    readonly initializerKind?: RustInitializerKind;
    readonly initializerType?: string;
    readonly fieldName?: string;
    readonly index?: number;
    readonly valuePath?: string;
    readonly parentSiteIdentity?: string;
}
export interface RustArchitectureLimit {
    readonly detail: string;
    readonly families: readonly string[];
}
export interface RustArchitectureFileFacts {
    readonly filePath: string;
    readonly module?: RustModuleMetrics;
    readonly declarations: readonly RustArchitectureDeclaration[];
    readonly members: readonly RustArchitectureMember[];
    readonly sites: readonly RustArchitectureSite[];
    readonly limits: readonly RustArchitectureLimit[];
}
export declare const allFamilies: readonly ["site:call", "site:unsafe", "site:lint-attribute", "site:ignored-test", "site:type-reference", "site:initializer", "member", "rust:architecture"];
export declare const sameNode: (left: RustSyntaxNode, right: RustSyntaxNode) => boolean;
export declare const expressionMacro: (node: RustSyntaxNode, parent: RustSyntaxNode | undefined, grandparent: RustSyntaxNode | undefined) => boolean;
export declare const spanOf: (node: RustSyntaxNode, filePath: string, start?: RustSyntaxNode) => RustArchitectureSpan;
export declare const namedParts: (node: RustSyntaxNode) => readonly RustSyntaxNode[];
export declare const calleeName: (node: RustSyntaxNode) => string;
export declare const receiverName: (node: RustSyntaxNode) => string | undefined;
export declare const ownName: (node: RustSyntaxNode) => string | undefined;
export declare const isNamedFunction: (node: RustSyntaxNode) => boolean;
export declare const visibilityFromModifier: (modifier: RustSyntaxNode | undefined) => RustVisibility;
export declare const visibilityOf: (node: RustSyntaxNode) => RustVisibility;
export interface Frame {
    readonly owner?: string;
    readonly ownerIdentity?: string;
    readonly functionName?: string;
    readonly modulePath: readonly string[];
    readonly modulePathKnown?: boolean;
    readonly inBlock?: boolean;
    readonly scopePath: readonly string[];
    readonly typeParams: ReadonlySet<string>;
    readonly inLoop: boolean;
    readonly inCfgTest: boolean;
    readonly inImpl?: boolean;
    readonly memberContext: boolean;
}
export declare const familyLimit: (detail: string, families?: readonly string[]) => RustArchitectureLimit;
export declare const hasUnsafeModifier: (node: RustSyntaxNode) => RustSyntaxNode | undefined;
export declare const declarationIdentity: (qualifiedName: string, line: number, column: number) => string;
