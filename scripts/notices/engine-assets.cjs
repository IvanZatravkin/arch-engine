// Notices for what is copied or ported into the engine's crates. The crates are read from wherever Cargo resolves
// them, in the engine's repository and in a program that uses the engine; no notice names that folder.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { readCargoMetadata } = require('./crates.cjs');
const {
    assertPublicText,
    compareBytes,
    fail,
    hashFilesDeterministically,
    loadUpstreamRustManifest,
    noticeText,
    read,
    verifyManifestFile,
} = require('./rust-text.cjs');

const TYPESCRIPT_SOURCE = 'https://github.com/microsoft/TypeScript.git';

const metadata = new Map();

function engineCrateDir(root, slug) {
    const name = `arch-engine-${slug}`;
    // A folder without a manifest has no Cargo to ask; its crates lie in crates/.
    if (!fs.existsSync(path.join(root, 'Cargo.toml'))) return path.join(root, 'crates', name);
    if (!metadata.has(root)) metadata.set(root, readCargoMetadata(root));
    const found = metadata.get(root).packages.filter((pkg) => pkg.name === name);
    if (found.length !== 1) fail(`Cargo metadata names ${found.length} packages called ${name}`);
    return path.dirname(found[0].manifest_path);
}

// A port says which version it follows; the manifest must name the same one.
const ENGINE_PORTS = {
    minimatch: { slug: 'facts', file: 'src/glob_set/mod.rs', follows: /minimatch\/(\d+(?:\.\d+)*)/ },
    yaml: { slug: 'lang-yaml', file: 'src/graph/yaml.rs', follows: /follow yaml (\d+(?:\.\d+)*)/ },
};

function engineCheck(root, name) {
    const port = Object.hasOwn(ENGINE_PORTS, name) ? ENGINE_PORTS[name] : null;
    if (!port) return null;
    return (entry) => {
        const file = path.join(engineCrateDir(root, port.slug), port.file);
        const short = path.basename(port.file);
        if (!fs.existsSync(file)) throw new Error(`Missing ${name} port file ${file}`);
        const version = read(file).match(port.follows)?.[1];
        if (version !== entry.version) {
            throw new Error(`${name} version mismatch: ${short} has ${version}, manifest has ${entry.version}`);
        }
    };
}

function fdlibmRow(root, staleMatchers = []) {
    const source = 'crates/arch-engine-facts/src/js/log.rs';
    const filePath = path.join(engineCrateDir(root, 'facts'), 'src/js/log.rs');
    if (!fs.existsSync(filePath)) fail(`Missing fdlibm source file ${filePath}`);
    const bytes = fs.readFileSync(filePath);
    const text = bytes.toString('utf8');
    const lines = text.split(/\r?\n/);
    const noticeLines = [];
    for (const line of lines) {
        if (line.startsWith('//')) noticeLines.push(line.replace(/^\/\/\s?/, ''));
        else break;
    }
    const content = noticeText(noticeLines.join('\n'));
    if (!/Sun Microsystems/i.test(content) || !/fdlibm/i.test(content)) {
        fail(`Missing Sun Microsystems fdlibm notice header in ${filePath}`);
    }
    assertPublicText(content, source, staleMatchers);
    return {
        package: 'Sun fdlibm (e_log.c, s_log1p.c)',
        version: '1993',
        target: 'embedded',
        license: ['Sun fdlibm permissive notice'],
        source,
        artifact: `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`,
        attribution: null,
        notices: [{ name: `NOTICE (${source}:1-4)`, content }],
    };
}

// A printed port path is `crates/<crate>/<file>`, where `{a,b}` stands for one file each.
function checkPrintedPaths(root, rustPath = '') {
    const written = rustPath.matchAll(/crates\/([^/\s]+)\/([^\s,{]+)(?:\{([^}]*)\}([^\s,]*))?/g);
    for (const [, crate, head, names = '', tail = ''] of written) {
        const dir = crate.startsWith('arch-engine-')
            ? engineCrateDir(root, crate.slice('arch-engine-'.length))
            : path.join(root, 'crates', crate);
        for (const name of names.split(',')) {
            const file = `${head}${name}${tail}`;
            if (!fs.existsSync(path.join(dir, file))) throw new Error(`Missing ported path crates/${crate}/${file}`);
        }
    }
}

// `checks` adds the caller's own ported sources: by entry name, a function that throws on a mismatch and may
// return the artifact hash of the entry.
function portedNoticeRows(root, staleMatchers = [], { checks = {} } = {}) {
    const { baseDir, manifestPath, manifest } = loadUpstreamRustManifest(root);
    if (!Array.isArray(manifest.ported) || !manifest.ported.length) {
        fail(`Missing ported third-party entries in ${manifestPath}`);
    }
    const rows = [];
    const errors = [];
    for (const entry of manifest.ported) {
        const id = `${entry?.name}@${entry?.version}`;
        if (
            !entry?.name ||
            !entry?.version ||
            !entry?.license ||
            !entry?.source ||
            !Array.isArray(entry.files) ||
            !entry.files.length
        ) {
            errors.push(`invalid ported entry ${id}`);
            continue;
        }
        const notices = [];
        const fileHashes = [];
        for (const item of entry.files) {
            try {
                const { content, sha256 } = verifyManifestFile(baseDir, `ported:${id}`, item, staleMatchers);
                notices.push({ name: `${item.name} (sha256:${sha256.slice(0, 12)})`, content });
                fileHashes.push(sha256);
            } catch (error) {
                errors.push(error.message);
            }
        }
        let artifact = `sha256-${fileHashes[0] ?? ''}`;
        const check = checks[entry.name] ?? engineCheck(root, entry.name);
        try {
            artifact = check?.(entry) ?? artifact;
            checkPrintedPaths(root, entry.rustPath);
        } catch (error) {
            errors.push(error.message);
            continue;
        }
        rows.push({
            package: `${entry.name} (ported into Rust)`,
            version: entry.version,
            target: 'embedded',
            license: [entry.license],
            source: entry.source,
            artifact,
            attribution: entry.rustPath ? `Ported path: ${entry.rustPath}` : null,
            notices,
        });
    }
    if (errors.length) fail(`Ported third-party license errors: ${errors.join('; ')}`);
    return rows;
}

function ts7LibsRow(root, staleMatchers = []) {
    const crate = engineCrateDir(root, 'tsrs');
    const libsDir = path.join(crate, 'libs');
    const sourceRsPath = path.join(crate, 'src/ts7_libs.rs');
    const filesRsPath = path.join(crate, 'src/ts7_libs/files.rs');
    if (!fs.existsSync(libsDir) || !fs.existsSync(sourceRsPath) || !fs.existsSync(filesRsPath)) {
        fail('Missing embedded TypeScript 7 library files under crates/arch-engine-tsrs/');
    }
    const sourceRs = read(sourceRsPath);
    const version = sourceRs.match(/pub const TS7_LIB_VERSION:\s*&str\s*=\s*"([^"]+)"/)?.[1];
    if (!version) fail(`Cannot identify TS7_LIB_VERSION in ${sourceRsPath}`);
    const filesRs = read(filesRsPath);
    const referenced = [...filesRs.matchAll(/include_str!\("([^"]+)"\)/g)]
        .map((match) => path.relative(libsDir, path.resolve(path.dirname(filesRsPath), match[1])))
        .sort(compareBytes);
    if (!referenced.length) fail(`No embedded library entries found in ${sourceRsPath}`);
    const diskLibs = fs
        .readdirSync(libsDir)
        .filter((name) => name.endsWith('.d.ts.txt'))
        .sort(compareBytes);
    if (JSON.stringify(referenced) !== JSON.stringify(diskLibs)) {
        fail('Embedded TypeScript 7 library list in ts7_libs.rs does not match crates/arch-engine-tsrs/libs/');
    }
    const files = referenced.map((name) => [name, fs.readFileSync(path.join(libsDir, name))]);
    const licenseContent = noticeText(read(path.join(libsDir, 'LICENSE')));
    const noticeContent = noticeText(read(path.join(libsDir, 'NOTICE.txt')));
    if (!licenseContent || !noticeContent) fail('Embedded TypeScript 7 library LICENSE or NOTICE.txt is empty');
    assertPublicText(licenseContent, 'crates/arch-engine-tsrs/libs/LICENSE', staleMatchers);
    assertPublicText(noticeContent, 'crates/arch-engine-tsrs/libs/NOTICE.txt', staleMatchers);
    return {
        package: 'TypeScript library definitions (embedded)',
        version,
        target: 'embedded',
        license: ['Apache-2.0'],
        source: TYPESCRIPT_SOURCE,
        artifact: hashFilesDeterministically(files),
        attribution: null,
        notices: [
            { name: 'LICENSE', content: licenseContent },
            { name: 'NOTICE.txt', content: noticeContent },
        ],
    };
}

module.exports = { TYPESCRIPT_SOURCE, engineCrateDir, fdlibmRow, portedNoticeRows, ts7LibsRow };
