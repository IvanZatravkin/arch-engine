// @feature unified-query-engine-cross-source-queries

import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIN_GLIBC = [2, 35];
const AVAILABLE = `linux-x64 with glibc ${MIN_GLIBC.join('.')} or newer`;
const PACKAGED = fileURLToPath(new URL('../../bin/arch-engine', import.meta.url));

function regularFile(file, label) {
    if (!isAbsolute(file)) {
        throw new Error(`arch-engine: ${label} must be an absolute path (got ${JSON.stringify(file)}).`);
    }
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isFile()) throw new Error(`arch-engine: ${label} is not a regular file: ${file}.`);
    return file;
}

function supportedGlibc(version) {
    const [major, minor] = (/^(\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);
    return major > MIN_GLIBC[0] || (major === MIN_GLIBC[0] && minor >= MIN_GLIBC[1]);
}

/**
 * The program inside this package, or the one ARCH_ENGINE_BINARY names. Nothing is searched: a program that
 * NODE_PATH or an analyzed project offers is never taken.
 */
// @topic query-engine-evaluation
export function defaultBinary({
    env = process.env,
    platform = process.platform,
    arch = process.arch,
    glibc = process.report?.getReport()?.header?.glibcVersionRuntime,
    packaged = PACKAGED,
} = {}) {
    if (env.ARCH_ENGINE_BINARY) {
        const named = regularFile(env.ARCH_ENGINE_BINARY, 'ARCH_ENGINE_BINARY');
        if (!named) throw new Error(`arch-engine: program not found at ARCH_ENGINE_BINARY=${env.ARCH_ENGINE_BINARY}.`);
        return named;
    }
    if (platform !== 'linux' || arch !== 'x64' || !glibc) {
        const system = platform === 'linux' ? `${platform}-${arch}-${glibc ? 'gnu' : 'musl'}` : `${platform}-${arch}`;
        throw new Error(`arch-engine has no build for ${system} yet. Available: ${AVAILABLE}.`);
    }
    if (!supportedGlibc(glibc)) {
        throw new Error(`arch-engine requires glibc ${MIN_GLIBC.join('.')} or newer (this system has ${glibc}).`);
    }
    const program = regularFile(packaged, 'the packaged program');
    if (!program) {
        throw new Error(
            [
                `arch-engine: program not found at ${packaged}.`,
                'If its archive was installed, delete node_modules and install again; adding the archive again is not enough.',
                'A package installed from a Git commit has no program: set ARCH_ENGINE_BINARY to one.',
                'In a source checkout, run `node scripts/build.cjs`.',
            ].join(' '),
        );
    }
    return program;
}
