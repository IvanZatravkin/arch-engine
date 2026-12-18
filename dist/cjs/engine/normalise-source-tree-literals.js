"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normaliseSourceTreeLiterals = void 0;
/** Purpose: Turn TypeScript call-literal facts into site entities and containment relations. */
const schema_1 = require("./schema");
const spanOf = (file, fact) => ({
    column: fact.column, file, line: fact.line,
    ...(fact.endLine === undefined ? {} : { endColumn: fact.endColumn, endLine: fact.endLine }),
});
const normaliseSourceTreeLiterals = (facts, ownerOf, entities, relations) => {
    for (const fact of facts) {
        const location = spanOf(fact.filePath, fact.location);
        const site = {
            attrs: {
                call: (0, schema_1.siteIdOf)("typescript", fact.callKind, fact.filePath, fact.callLocation.line, fact.callLocation.column, fact.callLocation.endLine, fact.callLocation.endColumn),
                callee: fact.callee, argument: fact.argument,
                ...(fact.property === undefined ? {} : { property: fact.property }),
            },
            certainty: "syntax", id: (0, schema_1.siteIdOf)("typescript", "literal", fact.filePath, fact.location.line, fact.location.column, fact.location.endLine, fact.location.endColumn),
            kind: "site", location, provider: "typescript", subkind: "literal", text: fact.value,
        };
        entities.push(site);
        const owner = ownerOf(fact.owner, fact.filePath);
        if (owner !== undefined)
            relations.push({
                certainty: "syntax", from: owner.id, kind: "contains", location, provider: "typescript", resolved: true, to: site.id,
            });
    }
};
exports.normaliseSourceTreeLiterals = normaliseSourceTreeLiterals;
