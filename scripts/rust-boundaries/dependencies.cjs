'use strict';

// Cargo resolves the package name but Rust code sees the dependency key.
function dependencyKey(dep, settings) {
    const { prefix, external, tables } = settings;
    if (tables.externalPrefix && dep.name.startsWith(tables.externalPrefix)) {
        const slug = dep.name.slice(tables.externalPrefix.length);
        if (external.includes(slug)) return prefix + slug;
    }
    return dep.name;
}

/** @topic rust-cargo-analysis */
function workspaceNames({ prefix, crates }) {
    return new Set(crates.map((slug) => prefix + slug));
}

function edgeNames(table, pkg, prefix) {
    return new Set((table[pkg.name.slice(prefix.length)] ?? []).map((slug) => prefix + slug));
}

function checkDependencies(pkg, workspace, code, report, settings) {
    const {
        prefix,
        tables: { edges: policy },
    } = settings;
    for (const dep of pkg.dependencies ?? []) {
        const key = dependencyKey(dep, settings);
        if (!workspace.has(dep.name) && key === dep.name) continue;
        const kind = dep.kind ?? 'normal';
        const name = (dep.rename ?? dep.name).replaceAll('-', '_');
        const allowedKinds = Object.entries(policy)
            .filter(([, table]) => edgeNames(table, pkg, prefix).has(key))
            .map(([dependencyKind]) => dependencyKind);
        const file = 'crates/' + pkg.name + '/Cargo.toml: ';
        if (!edgeNames(policy[kind] ?? {}, pkg, prefix).has(key) && allowedKinds.length === 1) {
            const onlyKind = allowedKinds[0];
            report(
                file +
                    kind +
                    ' dependency on ' +
                    dep.name +
                    ' is forbidden, use [' +
                    { normal: 'dependencies', dev: 'dev-dependencies', build: 'build-dependencies' }[onlyKind] +
                    '] only',
            );
        } else if (!edgeNames(policy[kind] ?? {}, pkg, prefix).has(key)) {
            report(file + pkg.name + ' may not depend on ' + dep.name + ', remove the dependency');
        } else if (!new RegExp('\\b' + name + '\\b').test(code)) {
            report(file + pkg.name + ' has no reference to ' + dep.name + ' in src or tests, remove the dependency');
        }
    }
}

function managedDependency(dep, names, settings, report) {
    const { prefix, tables } = settings;
    const key = dependencyKey(dep, settings);
    const alias = dep.rename ?? dep.name;
    if (names.has(dep.name)) return key;
    if (key !== dep.name) {
        if (alias !== key) report(dep.name + ' must use dependency key ' + key);
        return key;
    }
    const reserved = (name) =>
        name.replaceAll('_', '-').startsWith(prefix) ||
        (tables.externalPrefix && name.replaceAll('_', '-').startsWith(tables.externalPrefix));
    if (reserved(alias) || reserved(dep.name) || (tables.registryOnly && !dep.source?.startsWith('registry+')))
        report('unlisted dependency ' + dep.name + ' under key ' + alias);
}

function checkWorkspaceEdges(packages, report, settings) {
    const names = workspaceNames(settings);
    const { optionalEdgeFeatures, checkFeatureRelations } = settings.tables;
    const found = new Set();
    for (const pkg of packages) {
        found.add(pkg.name);
        if (!names.has(pkg.name)) {
            report('Missing workspace dependency rule for ' + pkg.name);
            continue;
        }
        const aliases = new Set();
        for (const dep of pkg.dependencies ?? []) {
            const file = 'crates/' + pkg.name + '/Cargo.toml: ';
            const key = managedDependency(dep, names, settings, (message) => report(file + message));
            if (!key) continue;
            const kind = dep.kind ?? 'normal';
            if (dep.target)
                report(
                    file +
                        kind +
                        ' dependency on ' +
                        dep.name +
                        ' is target-specific (' +
                        dep.target +
                        '); remove the target condition and declare the edge unconditionally',
                );
            const optionalFeature = optionalEdgeFeatures?.get(pkg.name + '\0' + key);
            const isOptional = optionalFeature !== undefined;
            if (Boolean(dep.optional) !== isOptional)
                report(
                    file +
                        dep.name +
                        ' must ' +
                        (isOptional
                            ? 'remain optional behind ' + optionalFeature + '-* features'
                            : 'be unconditional; remove optional feature gating'),
                );
            const alias = (dep.rename ?? dep.name).replaceAll('-', '_');
            const declaredName = key.replaceAll('-', '_');
            if (alias !== declaredName)
                report(file + 'workspace dependency ' + dep.name + ' must keep its crate name as alias; remove rename');
            const aliasKey = kind + '\0' + alias;
            if (aliases.has(aliasKey))
                report(
                    file +
                        'duplicate ' +
                        kind +
                        ' crate alias ' +
                        alias +
                        '; remove or rename one workspace dependency',
                );
            aliases.add(aliasKey);
        }
        checkFeatureRelations?.(pkg, report);
    }
    for (const name of names) {
        if (!found.has(name))
            report('Cargo.toml: add workspace package ' + name + ' with its declared dependency policy');
    }
}

module.exports = { checkDependencies, checkWorkspaceEdges, workspaceNames };
