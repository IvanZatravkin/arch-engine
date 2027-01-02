#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { checkDependencies, checkWorkspaceEdges, workspaceNames } = require('./rust-boundaries/dependencies.cjs');
const { checkExternalOwnership, checkLicenses } = require('./rust-boundaries/cargo-policy.cjs');
const dispatch = require('./rust-boundaries/dispatch.cjs');
const { packageCode, packageSpecs, production } = require('./rust-boundaries/source.cjs');
const scan = require('./rust-boundaries/index.cjs');
const { settings: ownSettings } = require('./boundary-settings.cjs');

const ROOT = path.resolve(__dirname, '..');

function fail(message) {
    console.error(`[check-rust-boundaries] FAIL: ${message}`);
    process.exitCode = 1;
}

function metadata(root) {
    try {
        const raw = execFileSync('cargo', ['metadata', '--format-version', '1', '--offline'], {
            cwd: root,
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
        });
        return JSON.parse(raw);
    } catch (error) {
        const detail =
            error.code === 'ENOENT' ? 'cargo is not installed or not on PATH' : error.stderr || error.message;
        throw new Error('cannot run cargo metadata --offline: ' + String(detail).trim(), { cause: error });
    }
}

function externalSources(meta, settings, report) {
    const prefix = settings.tables.externalPrefix;
    const external = [];
    for (const slug of settings.external) {
        const name = prefix + slug;
        const matches = meta.packages.filter((pkg) => pkg.name === name && !meta.workspace_members.includes(pkg.id));
        if (matches.length !== 1)
            report('Expected one external package ' + name + ' in cargo metadata, found ' + matches.length);
        else external.push(matches[0]);
    }
    return packageSpecs(meta.workspace_root, external, prefix);
}

function checkCargo(meta, packages, root, report, settings) {
    checkWorkspaceEdges(packages, report, settings);
    const names = workspaceNames(settings);
    for (const pkg of packages) checkDependencies(pkg, names, packageCode(root, pkg), report, settings);
    checkExternalOwnership(packages, report, settings.prefix);
    checkLicenses(meta, report);
    for (const rule of settings.rules) rule.cargo?.({ meta, packages, root, report, prefix: settings.prefix });
}

async function run(root, settings, { inventory = false, log } = {}) {
    const meta = metadata(root);
    const byId = new Map(meta.packages.map((pkg) => [pkg.id, pkg]));
    const packages = meta.workspace_members.map((id) => byId.get(id));
    const result = { issues: [], uses: undefined, ran: [], crates: packages.length };
    const report = (issue) => result.issues.push(issue);
    checkCargo(meta, packages, root, report, settings);
    const externalPackages = externalSources(meta, settings, report);
    if (!inventory) {
        if (result.issues.length) return result;
        const lists = dispatch.checkRegistrations(
            (file, issue) => report('crates/' + settings.prefix + file + ': ' + issue),
            root,
            settings,
            externalPackages,
        );
        log?.(
            '[check-rust-boundaries] registrations: ' +
                lists.map((list) => list.modules.size + ' ' + list.name).join(', '),
        );
    }
    const summary = await scan(root, report, packages, { settings, inventory, externalPackages, log });
    if (inventory) {
        summary.issues.push(...result.issues);
        return summary;
    }
    result.uses = summary;
    result.ran = ['shared', ...settings.rules.map((rule) => rule.name)];
    log?.('[check-rust-boundaries] ' + meta.packages.length + ' total packages');
    return result;
}

/** @topic rust-cargo-analysis */
async function check(root, settings, options) {
    return run(root, settings, options);
}

async function main() {
    const inventory = process.argv[2] === '--inventory';
    const root = inventory ? path.resolve(process.argv[3] ?? ROOT) : ROOT;
    const result = await run(root, ownSettings(), { inventory, log: inventory ? undefined : console.log });
    if (inventory) {
        console.log(JSON.stringify(result, null, 2));
        if (result.issues.length) process.exitCode = 1;
        return;
    }
    for (const issue of result.issues) fail(issue);
    if (!result.issues.length)
        console.log(
            '[check-rust-boundaries] PASS: ' +
                result.crates +
                ' workspace crates, rule sets: ' +
                result.ran.join(', ') +
                '.',
        );
}

if (require.main === module) main().catch((error) => fail(error.stack ?? String(error)));
module.exports = {
    check,
    macroModules: (root = ROOT) => dispatch.macroModules(root, ownSettings()),
    checkDependencies: (pkg, workspace, code, report) => checkDependencies(pkg, workspace, code, report, ownSettings()),
    checkRegistrations: (report = (file, issue) => fail(file + ': ' + issue), root = ROOT) =>
        dispatch.checkRegistrations(report, root, ownSettings()),
    checkSource: (file, source, lists, report) => dispatch.checkSource(file, source, lists, report, ownSettings()),
    production,
    extractRegistrationKeys: dispatch.extractRegistrationKeys,
};
