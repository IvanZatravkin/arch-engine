"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectRustCrateTree = void 0;
const crate_tree_cargo_1 = require("./crate-tree-cargo");
const crate_tree_modules_1 = require("./crate-tree-modules");
const crate_tree_uses_1 = require("./crate-tree-uses");
const collectRustCrateTree = (files, inventory, parser) => {
    const cargo = (0, crate_tree_cargo_1.collectCargoTree)(files, inventory);
    const modules = (0, crate_tree_modules_1.collectRustModules)(files, inventory, parser, cargo.files, cargo.roots, cargo.crateInputs);
    const uses = (0, crate_tree_uses_1.collectRustUses)(modules.modNodes, modules.moduleIdByNode, modules.useCfg, cargo.crateInputs, cargo.useDependencies);
    const limits = [];
    const seen = new Set();
    for (const limit of [...cargo.limits, ...modules.limits, ...uses.limits]) {
        const key = JSON.stringify(limit);
        if (!seen.has(key)) {
            seen.add(key);
            limits.push(limit);
        }
    }
    return {
        workspaces: cargo.workspaces, crates: cargo.crates, dependencies: cargo.dependencies,
        modules: modules.modules, uses: uses.uses, limits,
    };
};
exports.collectRustCrateTree = collectRustCrateTree;
