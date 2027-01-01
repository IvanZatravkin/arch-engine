"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectModuleObservations = collectModuleObservations;
const modules_1 = require("./ts7-evidence/modules");
const ts7_session_1 = require("./ts7-session");
function collectModuleObservations(context, modules, sourceFiles) {
    const session = (0, ts7_session_1.requireQuerySession)(context);
    const nodes = [];
    const visit = (node) => {
        nodes.push(node);
        node.forEachChild(visit);
    };
    const sources = modules.map(({ absolutePath, filePath }) => {
        const source = sourceFiles.get(absolutePath);
        if (!source)
            throw new Error(`Checked source is not loaded: ${filePath}`);
        visit(source);
        return source;
    });
    return (0, modules_1.projectModules)(session, context, { nodes, sources });
}
