"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectSessionDeclarations = void 0;
exports.collectReviewTree = collectReviewTree;
const content_1 = require("./ts7-evidence/content");
const declarations_1 = require("./ts7-evidence/declarations");
const exports_1 = require("./ts7-evidence/exports");
const modules_1 = require("./ts7-evidence/modules");
const relations_1 = require("./ts7-evidence/relations");
const semantics_1 = require("./ts7-evidence/semantics");
const sites_1 = require("./ts7-evidence/sites");
const ts7_session_1 = require("./ts7-session");
const collectSessionDeclarations = (session, files) => (0, declarations_1.collectIndex)(session, files).declarationAt;
exports.collectSessionDeclarations = collectSessionDeclarations;
function collectReviewTree(context, modules) {
    const session = (0, ts7_session_1.requireQuerySession)(context);
    const host = (0, ts7_session_1.hostForSession)(session);
    const index = (0, declarations_1.collectIndex)(session, modules.map(({ filePath }) => filePath));
    const fingerprint = (0, content_1.contentIndex)(index);
    const sites = (0, sites_1.planSites)(index.nodes);
    const answers = (0, semantics_1.querySites)(session, index, sites);
    const moduleResult = (0, modules_1.collectModules)(session, context, index, answers, fingerprint);
    const { components, symbolSites, dynamicBoundaries, symbolRelations, dynamic } = (0, relations_1.collectRelations)(session, index, sites, answers, moduleResult, fingerprint, context);
    const typescriptEvidence = {
        ...(0, exports_1.collectDeclarations)(session, index, answers, components, fingerprint),
        moduleSites: moduleResult.observations, symbolSites, dynamicBoundaries,
        diagnostics: host.diagnostics,
        ...(host.baseUrlCompatibility ? { baseUrlCompatibility: host.baseUrlCompatibility } : {}),
    };
    return {
        ...moduleResult, typescriptEvidence, symbolRelations,
        index, sites, answers, dynamic, nodes: index.nodes, declarationAt: index.declarationAt,
    };
}
