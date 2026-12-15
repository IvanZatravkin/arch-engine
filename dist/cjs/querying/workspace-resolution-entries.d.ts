/** Purpose: List the module specifiers a source file contributes to resolution when no compiler program has supplied them. */
import { ts } from "ts-morph";
/** Use the program's lists when they exist; otherwise walk the AST with the same ambient and augmentation rules. */
export declare const collectResolutionEntries: (source: ts.SourceFile) => readonly ts.StringLiteralLike[];
