"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectResolutionEntries = void 0;
/** Purpose: List the module specifiers a source file contributes to resolution when no compiler program has supplied them. */
const ts_morph_1 = require("ts-morph");
/** Use the program's lists when they exist; otherwise walk the AST with the same ambient and augmentation rules. */
const collectResolutionEntries = (source) => {
    const internal = source;
    if (internal.imports !== undefined) {
        const ambient = new Set(internal.ambientModuleNames ?? []);
        const augmentations = (internal.moduleAugmentations ?? []).filter((node) => ts_morph_1.ts.isStringLiteral(node));
        return [...internal.imports, ...augmentations].filter((entry) => !ambient.has(entry.text));
    }
    const staticEntries = [];
    const dynamicEntries = [];
    const augmentations = [];
    const ambientNames = new Set();
    const externalModule = ts_morph_1.ts.isExternalModule(source);
    const jsFile = (source.flags & ts_morph_1.ts.NodeFlags.JavaScriptFile) !== 0;
    const isRelative = (text) => text.startsWith("./") || text.startsWith("../") || text === "." || text === "..";
    const visit = (node, inAmbient) => {
        const literal = (ts_morph_1.ts.isImportDeclaration(node) || ts_morph_1.ts.isExportDeclaration(node)) ? node.moduleSpecifier
            : ts_morph_1.ts.isImportEqualsDeclaration(node) && ts_morph_1.ts.isExternalModuleReference(node.moduleReference) ? node.moduleReference.expression : undefined;
        if (literal !== undefined && ts_morph_1.ts.isStringLiteralLike(literal) && (!inAmbient || !isRelative(literal.text)))
            staticEntries.push(literal);
        else if (ts_morph_1.ts.isImportTypeNode(node) && ts_morph_1.ts.isLiteralTypeNode(node.argument) && ts_morph_1.ts.isStringLiteralLike(node.argument.literal))
            dynamicEntries.push(node.argument.literal);
        else if (ts_morph_1.ts.isCallExpression(node) && (node.expression.kind === ts_morph_1.ts.SyntaxKind.ImportKeyword || (jsFile && ts_morph_1.ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
            if (node.arguments[0] !== undefined && ts_morph_1.ts.isStringLiteralLike(node.arguments[0]))
                dynamicEntries.push(node.arguments[0]);
        }
        else if (ts_morph_1.ts.isModuleDeclaration(node) && ts_morph_1.ts.isStringLiteral(node.name) && (inAmbient || (ts_morph_1.ts.getCombinedModifierFlags(node) & ts_morph_1.ts.ModifierFlags.Ambient) !== 0 || source.isDeclarationFile)) {
            // A top-level declare module in a declaration file defines that module itself, even when the file is an external module.
            if (!inAmbient && source.isDeclarationFile)
                ambientNames.add(node.name.text);
            else if (externalModule || (inAmbient && !isRelative(node.name.text)))
                augmentations.push(node.name);
            if (node.body !== undefined)
                ts_morph_1.ts.forEachChild(node.body, (child) => visit(child, true));
            return;
        }
        ts_morph_1.ts.forEachChild(node, (child) => visit(child, inAmbient));
    };
    visit(source, false);
    return [...staticEntries, ...dynamicEntries, ...augmentations].filter((entry) => !ambientNames.has(entry.text));
};
exports.collectResolutionEntries = collectResolutionEntries;
