"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compilerIdentity = exports.typescriptFactsVersion = exports.typescriptProviderKey = void 0;
const ts7_libraries_1 = require("../snapshot/ts7-libraries");
exports.typescriptProviderKey = "typescript-v4";
exports.typescriptFactsVersion = 8;
/** Shared by store keys and consumers that cache projections before opening the engine. */
const compilerIdentity = () => {
    try {
        const { identity } = (0, ts7_libraries_1.loadTs7Libraries)();
        if (!identity)
            return undefined;
        return [
            identity,
            exports.typescriptProviderKey,
            `facts/${exports.typescriptFactsVersion}`,
            "workspace-resolver/3",
            "signature-printer/4",
            "review-evidence/5",
        ].join(";");
    }
    catch {
        // Collection can explain a missing compiler. A cache hit would mask the failure.
        return undefined;
    }
};
exports.compilerIdentity = compilerIdentity;
