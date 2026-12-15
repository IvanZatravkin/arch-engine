"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectPackageDeclarations = void 0;
/** Purpose: Resolve authored exports and preserve their declaration provenance. */
const node_path_1 = __importDefault(require("node:path"));
const ts_morph_1 = require("ts-morph");
const relative = (value) => value.replaceAll("\\", "/");
const positionOf = (source, node) => {
    const { character, line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    const end = source.getLineAndCharacterOfPosition(node.getEnd());
    return { column: character + 1, endColumn: end.character + 1, endLine: end.line + 1, line: line + 1 };
};
const exportAliasLocations = (source, declaration, name, subpath, module, rootDirectory) => {
    const locations = [];
    for (const exportDeclaration of source.getExportDeclarations()) {
        for (const specifier of exportDeclaration.getNamedExports()) {
            if ((specifier.getAliasNode()?.getText() ?? specifier.getName()) === name)
                locations.push({
                    filePath: relative(node_path_1.default.relative(rootDirectory, source.getFilePath())), module, name, subpath,
                    ...positionOf(source.compilerNode, specifier.compilerNode),
                });
        }
    }
    if (locations.length === 0) {
        const declarationSource = declaration.getSourceFile();
        locations.push({
            filePath: relative(node_path_1.default.relative(rootDirectory, declarationSource.getFilePath())), module, name, subpath,
            ...positionOf(declarationSource.compilerNode, declaration.compilerNode),
        });
    }
    return locations;
};
const hasJsDoc = (node) => ts_morph_1.ts.getJSDocCommentsAndTags(node.compilerNode).some((doc) => (ts_morph_1.ts.getTextOfJSDocComment(doc.comment)?.trim().length ?? 0) > 0 || (ts_morph_1.ts.isJSDoc(doc) && (doc.tags?.length ?? 0) > 0));
const declarationKindOf = (node) => {
    if (ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isClassExpression(node))
        return "class";
    if (ts_morph_1.Node.isEnumDeclaration(node))
        return "enum";
    if (ts_morph_1.Node.isFunctionDeclaration(node) || ts_morph_1.Node.isFunctionExpression(node) || ts_morph_1.Node.isArrowFunction(node))
        return "function";
    if (ts_morph_1.Node.isInterfaceDeclaration(node))
        return "interface";
    if (ts_morph_1.Node.isModuleDeclaration(node))
        return "namespace";
    if (ts_morph_1.Node.isTypeAliasDeclaration(node))
        return "type";
    if (ts_morph_1.Node.isVariableDeclaration(node) || ts_morph_1.Node.isExportAssignment(node))
        return "variable";
    return "member";
};
const publicMember = (node) => {
    if (ts_morph_1.Node.isConstructorDeclaration(node))
        return false;
    const modifiers = ts_morph_1.ts.canHaveModifiers(node.compilerNode) ? ts_morph_1.ts.getModifiers(node.compilerNode) ?? [] : [];
    return !modifiers.some((modifier) => modifier.kind === ts_morph_1.ts.SyntaxKind.PrivateKeyword || modifier.kind === ts_morph_1.ts.SyntaxKind.ProtectedKeyword) &&
        !(ts_morph_1.Node.hasName(node) && node.getName().startsWith("#"));
};
const isSurfaceMember = (node) => ts_morph_1.Node.isMethodDeclaration(node) || ts_morph_1.Node.isMethodSignature(node) ||
    ts_morph_1.Node.isPropertyDeclaration(node) || ts_morph_1.Node.isPropertySignature(node) || ts_morph_1.Node.isGetAccessorDeclaration(node) ||
    ts_morph_1.Node.isSetAccessorDeclaration(node) || ts_morph_1.Node.isEnumMember(node) || ts_morph_1.Node.isParameterDeclaration(node);
const memberNodesOf = (node) => {
    if (ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isClassExpression(node) || ts_morph_1.Node.isInterfaceDeclaration(node) || ts_morph_1.Node.isEnumDeclaration(node)) {
        const members = [];
        for (const member of node.getMembers()) {
            if (!isSurfaceMember(member) || !publicMember(member))
                continue;
            if (ts_morph_1.Node.isMethodDeclaration(member))
                members.push(...member.getOverloads());
            members.push(member);
        }
        const parameters = ts_morph_1.Node.isClassDeclaration(node) || ts_morph_1.Node.isClassExpression(node)
            ? node.getConstructors().flatMap((constructor) => constructor.getParameters().filter((parameter) => ts_morph_1.ts.canHaveModifiers(parameter.compilerNode) && (ts_morph_1.ts.getModifiers(parameter.compilerNode) ?? []).some((modifier) => modifier.kind === ts_morph_1.ts.SyntaxKind.PublicKeyword || modifier.kind === ts_morph_1.ts.SyntaxKind.ReadonlyKeyword) && publicMember(parameter)))
            : [];
        return [...members, ...parameters];
    }
    return [];
};
const collectPackageDeclarations = (entries, context, project, ambiguousExports) => {
    const ambiguous = new Set(ambiguousExports.map(({ filePath, name }) => `${filePath}\u0000${name}`));
    const moduleKinds = new Map(context.sourceModules.map(({ filePath, kind }) => [relative(filePath), kind]));
    const groups = new Map();
    const add = (node, alias, parent) => {
        const name = ts_morph_1.Node.hasName(node) ? node.getName() : alias.name;
        const kind = parent === undefined ? declarationKindOf(node) : "member";
        const qualifiedName = parent === undefined ? name : `${parent.name}.${name}`;
        const filePath = relative(node_path_1.default.relative(context.rootDirectory, node.getSourceFile().getFilePath()));
        const isStatic = ts_morph_1.Node.isMethodDeclaration(node) || ts_morph_1.Node.isPropertyDeclaration(node) || ts_morph_1.Node.isGetAccessorDeclaration(node) ||
            ts_morph_1.Node.isSetAccessorDeclaration(node) ? node.isStatic() : false;
        const key = parent === undefined
            ? `${filePath}:${ts_morph_1.Node.isFunctionDeclaration(node) ? `${kind}:${name}` : node.getStart()}`
            : `${filePath}:${parent.kind}:${parent.name}:${qualifiedName}:${isStatic}`;
        const group = groups.get(key) ?? {
            aliases: [], kind, name, nodes: [], ...(parent === undefined ? {} : { parentKind: parent.kind, parentName: parent.name }),
            qualifiedName, static: isStatic,
        };
        if (!group.aliases.some((item) => item.filePath === alias.filePath && item.module === alias.module &&
            item.name === alias.name && item.subpath === alias.subpath && item.line === alias.line && item.column === alias.column))
            group.aliases.push(alias);
        if (!group.nodes.includes(node))
            group.nodes.push(node);
        groups.set(key, group);
        if (parent === undefined && name !== undefined &&
            (kind === "class" || kind === "interface" || kind === "enum"))
            for (const member of memberNodesOf(node)) {
                const memberName = ts_morph_1.Node.hasName(member) ? member.getName() : member.getKindName();
                add(member, { ...alias, name: `${alias.name}.${memberName}` }, { kind, name });
            }
    };
    const visit = (source, subpath, prefix, entryModule, ancestors) => {
        if (ancestors.has(source))
            return;
        const filePath = relative(node_path_1.default.relative(context.rootDirectory, source.getFilePath()));
        for (const [name, nodes] of source.getExportedDeclarations())
            for (const node of nodes) {
                if (ambiguous.has(`${filePath}\u0000${name}`))
                    continue;
                if (ts_morph_1.Node.isSourceFile(node) && !node.isInNodeModules()) {
                    visit(node, subpath, `${prefix}${name}.`, entryModule, new Set([...ancestors, source]));
                    continue;
                }
                const exportedName = `${prefix}${name}`;
                const aliases = exportAliasLocations(source, node, name, subpath, entryModule, context.rootDirectory)
                    .map((alias) => ({ ...alias, name: `${prefix}${alias.name}` }));
                for (const alias of aliases.length === 0 ? [{
                        ...positionOf(node.getSourceFile().compilerNode, node.compilerNode),
                        filePath: relative(node_path_1.default.relative(context.rootDirectory, node.getSourceFile().getFilePath())),
                        module: entryModule, name: exportedName, subpath,
                    }] : aliases)
                    add(node, alias);
            }
    };
    for (const entry of entries) {
        if (entry.state !== "resolved" || entry.module === undefined)
            continue;
        const source = project.getSourceFile(context.files.absolute(entry.module));
        if (source !== undefined)
            visit(source, entry.subpath, "", entry.module, new Set());
    }
    return [...groups].map(([, { aliases, kind, name, nodes, parentKind, parentName, qualifiedName, static: isStatic }]) => {
        const node = nodes[0];
        const source = node.getSourceFile();
        const filePath = relative(node_path_1.default.relative(context.rootDirectory, source.getFilePath()));
        const { character, line } = source.compilerNode.getLineAndCharacterOfPosition(node.getStart());
        const end = source.compilerNode.getLineAndCharacterOfPosition(node.getEnd());
        return {
            aliases,
            column: character + 1,
            documented: (() => {
                const visible = nodes.filter((item) => (ts_morph_1.Node.isMethodDeclaration(item) || ts_morph_1.Node.isFunctionDeclaration(item)) && item.getBody() === undefined);
                return (visible.length > 0 ? visible : nodes).some(hasJsDoc);
            })(),
            external: source.isInNodeModules() || relative(node_path_1.default.relative(context.rootDirectory, source.getFilePath())).startsWith("../"),
            endColumn: end.character + 1,
            endLine: end.line + 1,
            exportedAs: aliases.map(({ name, subpath }) => ({ name, subpath })),
            filePath,
            kind,
            line: line + 1,
            locations: nodes.map((item) => positionOf(item.getSourceFile().compilerNode, item.compilerNode)),
            moduleKind: moduleKinds.get(filePath),
            name,
            ...(parentKind === undefined ? {} : { parentKind, parentName }),
            qualifiedName,
            static: isStatic,
        };
    }).sort((left, right) => `${left.filePath}:${left.line}:${left.name}`.localeCompare(`${right.filePath}:${right.line}:${right.name}`));
};
exports.collectPackageDeclarations = collectPackageDeclarations;
