"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectCallSite = void 0;
const support_1 = require("./support");
/** Emits a syntactic call or expression-macro site when `node` represents an invocation. */
const collectCallSite = (node, parent, grandparent, siteAnchor, outer, current, currentOwner, currentOwnerIdentity, filePath, source, sourceOffset, sites) => {
    if (node.type !== "call_expression" && node.type !== "method_call_expression" &&
        !(node.type === "macro_invocation" && (0, support_1.expressionMacro)(node, parent, grandparent)))
        return;
    const macro = node.type === "macro_invocation";
    const writtenCallee = macro || node.type === "method_call_expression" ? undefined : node.childForFieldName("function");
    const genericCallee = writtenCallee?.type === "generic_function" ? writtenCallee.namedChildren[0] : writtenCallee;
    const method = node.type === "method_call_expression" ||
        (genericCallee?.type === "field_expression" && writtenCallee?.type !== "parenthesized_expression");
    const field = method ? genericCallee?.namedChildren.filter(({ type }) => type !== "line_comment" && type !== "block_comment") : undefined;
    const macroPath = macro ? node.namedChildren.find(({ type }) => type !== "line_comment" && type !== "block_comment" && type !== "token_tree") : undefined;
    const bang = macro ? node.children.find(({ type }) => type === "!") : undefined;
    const operand = (macro ? macroPath : method ? field?.at(-1) ?? node.childForFieldName("method") ?? undefined : writtenCallee) ?? undefined;
    const receiverNode = method ? node.childForFieldName("receiver") ?? field?.[0] : undefined;
    const methodName = method ? operand?.text : undefined;
    const receiver = receiverNode === null || receiverNode === undefined ? undefined : (0, support_1.receiverName)(receiverNode);
    const text = macro ? `${operand === undefined ? "<expr>" : (0, support_1.calleeName)(operand)}!` : method ? `${receiver ?? ""}.${methodName ?? "<method>"}` :
        operand === undefined ? "<expr>" : (0, support_1.calleeName)(operand);
    const writtenOperand = macro
        ? (bang?.endPosition === undefined ? `${macroPath?.text ?? "<expr>"}${bang?.text ?? ""}` : source.slice(sourceOffset(node.startPosition), sourceOffset(bang.endPosition)))
        : method ? (writtenCallee?.text ?? `${receiverNode?.text ?? ""}.${methodName ?? "<method>"}`) : (writtenCallee?.text ?? node.text);
    sites.push({
        ...(0, support_1.spanOf)(node, filePath, macro ? node : siteAnchor ?? outer[0] ?? node),
        callKind: macro ? "macro" : method ? "method" : "function",
        enclosingFunction: current.functionName ?? "<module>",
        inCfgTest: current.inCfgTest,
        inLoop: current.inLoop,
        kind: "call",
        modulePath: current.modulePath.join("::"),
        ...(currentOwner === undefined ? {} : { ownerQualifiedName: currentOwner }),
        ...(currentOwnerIdentity === undefined ? {} : { ownerIdentity: currentOwnerIdentity }),
        text,
        writtenOperand,
    });
};
exports.collectCallSite = collectCallSite;
