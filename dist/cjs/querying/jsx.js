"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.jsxIntrinsicName = exports.createJsxQuery = void 0;
/** Purpose: Select JSX elements by configured syntax and resolved package origins. */
const ast = __importStar(require("typescript7/ast"));
const index_1 = require("./index");
const legacy_position_1 = require("./legacy-position");
const ts7_session_syntax_1 = require("./ts7-session-syntax");
const ts7_symbols_1 = require("./ts7-symbols");
const matchesOrigin = (session, node, selector) => (0, ts7_symbols_1.comesFromPackageExport)(session, node, selector) ||
    (ast.isPropertyAccessExpression(node) && (0, ts7_symbols_1.comesFromPackageExport)(session, node.expression, selector));
const jsxIntrinsicName = (tag) => ast.isIdentifier(tag) && /^[a-z]/u.test(tag.getText()) ? tag.getText() : undefined;
exports.jsxIntrinsicName = jsxIntrinsicName;
const openingElements = (source) => {
    const elements = [];
    const visit = (node) => {
        if (ast.isJsxOpeningLikeElement(node))
            elements.push(node);
        node.forEachChild(visit);
    };
    visit(source);
    return elements;
};
const createJsxQuery = (config) => {
    if (config.id.trim().length === 0)
        throw new Error("JSX query id must be non-empty.");
    if (config.attributes?.some((name) => name.trim().length === 0) === true ||
        config.intrinsics?.some((name) => name.trim().length === 0) === true ||
        config.origins?.some(({ exportName, packageName }) => exportName.trim().length === 0 || packageName.trim().length === 0) === true)
        throw new Error("JSX query selectors must be non-empty.");
    const key = (0, index_1.defineFactKey)(config.id);
    return {
        key,
        collect: (context) => {
            const session = (0, index_1.requireQuerySession)(context);
            const production = new Set(context.sourceModules
                .filter(({ kind }) => (0, index_1.isRuntimeModule)(kind)).map(({ filePath }) => filePath));
            return [...production].flatMap((filePath) => {
                if (!/\.[cm]?[jt]sx?$/iu.test(filePath))
                    return [];
                const source = (0, ts7_session_syntax_1.selectedSource)(session, filePath);
                const elements = openingElements(source);
                if (elements.length === 0)
                    return [];
                const checked = (0, ts7_session_syntax_1.isChecked)(session, source);
                if (checked)
                    (0, ts7_symbols_1.primeSymbols)(session, elements.map(({ tagName }) => tagName));
                return elements.flatMap((element) => {
                    const tag = element.tagName;
                    const tagName = tag.getText();
                    const intrinsic = jsxIntrinsicName(tag);
                    const origins = checked ? (config.origins ?? []).filter((selector) => matchesOrigin(session, tag, selector)) : [];
                    const selected = (config.intrinsics?.includes(intrinsic ?? "") ?? false) ||
                        origins.length > 0 ||
                        (config.intrinsics === undefined && config.origins === undefined);
                    if (!selected)
                        return [];
                    return [{
                            attributes: element.attributes.properties.flatMap((attribute) => {
                                if (!ast.isJsxAttribute(attribute))
                                    return [];
                                const name = attribute.name.getText();
                                return config.attributes?.includes(name) === false
                                    ? []
                                    : [{ name, value: attribute.initializer?.getText() ?? "" }];
                            }),
                            filePath,
                            intrinsic,
                            line: (0, legacy_position_1.legacyPosition)(element).line,
                            origins,
                            tag: tagName,
                            target: checked ? (0, ts7_symbols_1.identitiesOf)(session, tag, context.rootDirectory) : [],
                        }];
                });
            });
        },
    };
};
exports.createJsxQuery = createJsxQuery;
