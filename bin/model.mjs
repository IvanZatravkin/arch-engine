// @feature unified-query-engine-cross-source-queries

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, rmSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MODEL_REVISION = '516f4baf13dec4ddddda8631e019b5737c8bc250';
const LIBRARY = 'lib/libonnxruntime.so.1.23.2';
// Written last: its presence says that the download is complete.
const MARKER = `${LIBRARY}.sha256`;
const STALL_MS = 60_000;
const HUB = `https://huggingface.co/jinaai/jina-embeddings-v2-base-code/resolve/${MODEL_REVISION}`;

const SOURCES = {
    files: [
        {
            name: 'model_quantized.onnx',
            url: `${HUB}/onnx/model_quantized.onnx`,
            size: 161_895_621,
            sha256: 'ed45870251c9f0cf656e78aab0d37a23489066df8a222bb1c8caf8a45f2cb16d',
        },
        {
            name: 'tokenizer.json',
            url: `${HUB}/tokenizer.json`,
            size: 2_561_316,
            sha256: 'b01c78a902aa4facb2f47f95449f48e2f7bbfea5d2472ee2f6ce92323c6f86e5',
        },
    ],
    // The runtime comes as an archive, from which only the library and its licence files are taken.
    archive: {
        url: 'https://github.com/microsoft/onnxruntime/releases/download/v1.23.2/onnxruntime-linux-x64-1.23.2.tgz',
        size: 8_309_231,
        sha256: '1fa4dcaef22f6f7d5cd81b28c2800414350c10116f5fdd46a2160082551c5f9b',
    },
};

const USAGE = `arch-engine model get   fetch the model for search by meaning, once per machine

This is the only command that uses the network. It sends nothing about your project.
The files go to $ARCH_ENGINE_MODEL, else into the cache folder. To use a machine without network,
copy that whole folder. The .sha256 file beside the library protects against a damaged or half copy,
not against somebody who can write into the folder.
`;

// The folder the program reads the model from.
function modelFolder({ ARCH_ENGINE_MODEL, XDG_CACHE_HOME, HOME }) {
    if (ARCH_ENGINE_MODEL) return resolve(ARCH_ENGINE_MODEL);
    const cache = isAbsolute(XDG_CACHE_HOME ?? '') ? XDG_CACHE_HOME : join(HOME || homedir(), '.cache');
    return resolve(cache, 'arch-engine', 'models', MODEL_REVISION);
}

const say = (line) => process.stdout.write(`${line}\n`);

async function hashOf(file) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}

async function isFile(file) {
    try {
        return (await stat(file)).isFile();
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
}

async function matches(file, { size, sha256 }) {
    return (await isFile(file)) && (await stat(file)).size === size && (await hashOf(file)) === sha256;
}

async function libraryIsGood(folder) {
    const [library, marker, licence] = [LIBRARY, MARKER, 'lib/LICENSE'].map((name) => join(folder, name));
    if (!(await isFile(library)) || !(await isFile(marker)) || !(await isFile(licence))) return false;
    return (await readFile(marker, 'utf8')).trim() === (await hashOf(library));
}

// Reads no more than the expected size, and gives up on a server that stops sending.
async function download({ url, size, sha256 }, file) {
    say(`Fetching ${size.toLocaleString('en-US')} bytes from ${url}`);
    const abort = new AbortController();
    const stalled = () => abort.abort(new Error(`no data for ${STALL_MS / 1000} s`));
    let timer = setTimeout(stalled, STALL_MS);
    const hash = createHash('sha256');
    let count = 0;
    try {
        const response = await fetch(url, { signal: abort.signal });
        if (!response.ok) {
            await response.body?.cancel();
            throw new Error(`the server answered ${response.status}`);
        }
        await pipeline(
            response.body,
            async function* (chunks) {
                for await (const chunk of chunks) {
                    clearTimeout(timer);
                    timer = setTimeout(stalled, STALL_MS);
                    count += chunk.length;
                    if (count > size) throw new Error(`more than the expected ${size} bytes`);
                    hash.update(chunk);
                    yield chunk;
                }
            },
            createWriteStream(file, { flags: 'wx' }),
            { signal: abort.signal },
        );
        if (count !== size) throw new Error(`${count} bytes where ${size} were expected`);
        const digest = hash.digest('hex');
        if (digest !== sha256) throw new Error(`SHA-256 ${digest} where ${sha256} was expected`);
    } catch (error) {
        const reason = abort.signal.reason?.message ?? error.cause?.message ?? error.message;
        throw new Error(`${url}: ${reason}`, { cause: error });
    } finally {
        clearTimeout(timer);
    }
}

// Gives `file` its final name only when the check inside `write` passed. `pending` is what a signal removes.
async function place(pending, file, write) {
    const part = `${file}.part-${randomUUID()}`;
    pending.add(part);
    try {
        await write(part);
        await rename(part, file);
    } finally {
        await rm(part, { force: true });
        pending.delete(part);
    }
}

async function unpack(archive, into) {
    // -P lists the names as stored, so that a path which leaves the folder is seen and refused.
    const { stdout } = await execFileAsync('tar', ['-P', '-tzf', archive], { maxBuffer: 1024 * 1024 });
    const names = stdout.split('\n').filter(Boolean);
    const outside = names.find((name) => name.startsWith('/') || name.split('/').includes('..'));
    if (outside) throw new Error(`the archive has a path that leaves its folder: ${outside}`);
    const wanted = new Map();
    for (const name of names) {
        const inner = name.replace(/^\.\//, '').split('/').slice(1).join('/');
        if ([LIBRARY, 'LICENSE', 'ThirdPartyNotices.txt'].includes(inner)) wanted.set(inner, name);
    }
    for (const needed of [LIBRARY, 'LICENSE']) {
        if (!wanted.has(needed)) throw new Error(`the archive has no ${needed}`);
    }
    await execFileAsync('tar', ['-xzf', archive, '-C', into, '--no-same-owner', '--', ...wanted.values()]);
    const files = new Map([...wanted].map(([inner, name]) => [inner, join(into, name)]));
    for (const [inner, file] of files) {
        if (!(await lstat(file)).isFile()) throw new Error(`${inner} in the archive is not a plain file`);
    }
    return files;
}

async function fetchLibrary(pending, folder, archive) {
    const work = await mkdtemp(join(folder, '.unpack-'));
    pending.add(work);
    try {
        const packed = join(work, 'runtime.tgz');
        await download(archive, packed);
        const files = await unpack(packed, work);
        // The library last: the licence files are there whenever it is.
        const library = files.get(LIBRARY);
        files.delete(LIBRARY);
        for (const [inner, file] of files) await rename(file, join(folder, 'lib', inner));
        await rename(library, join(folder, LIBRARY));
    } finally {
        await rm(work, { recursive: true, force: true });
        pending.delete(work);
    }
}

async function fetchMissing(folder, sources, pending) {
    await mkdir(join(folder, 'lib'), { recursive: true });
    const missing = [];
    for (const source of sources.files) {
        if (!(await matches(join(folder, source.name), source))) missing.push(source);
    }
    const library = await libraryIsGood(folder);
    if (library && !missing.length) return say('Everything is there; nothing was fetched.');
    await rm(join(folder, MARKER), { force: true });
    for (const source of missing) {
        await place(pending, join(folder, source.name), (part) => download(source, part));
    }
    if (!library) await fetchLibrary(pending, folder, sources.archive);
    const digest = await hashOf(join(folder, LIBRARY));
    await place(pending, join(folder, MARKER), (part) => writeFile(part, `${digest}\n`));
    say('The model is ready.');
}

async function get(sources) {
    const folder = modelFolder(process.env);
    say(`Model folder: ${folder}`);
    const pending = new Set();
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    // An interrupted download leaves nothing half done; the signal then ends the process as usual.
    const interrupted = (signal) => {
        for (const path of pending) rmSync(path, { recursive: true, force: true });
        process.kill(process.pid, signal);
    };
    for (const signal of signals) process.once(signal, interrupted);
    try {
        await fetchMissing(folder, sources, pending);
        return 0;
    } finally {
        for (const signal of signals) process.removeListener(signal, interrupted);
    }
}

/** `sources` is what `get` fetches; only the tests name other ones. */
// @topic search-ranking
export async function main(args, sources = SOURCES) {
    if (args.includes('--help') || args.includes('-h')) {
        process.stdout.write(USAGE);
        return 0;
    }
    if (args.length !== 1 || args[0] !== 'get') {
        process.stderr.write(USAGE);
        return 2;
    }
    try {
        return await get(sources);
    } catch (error) {
        process.stderr.write(`arch-engine model get: ${error.message}\n`);
        return 1;
    }
}
