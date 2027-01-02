#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defaultBinary } from '../clients/query/locate.mjs';

// Commands written in JavaScript. A file is loaded only when its command is asked for.
const commands = new Map([
    ['model', './model.mjs'],
    ['check-tags', '../clients/query/check-tags.mjs'],
]);
const removed = new Set(['owners', '--dir', '--rev']);
const USAGE = `arch-engine — reads a repository state and answers questions about it.

Commands:
  query [options]       Run a query or batch against a commit, :staged or :working
  model get             Fetch the meaning model once per machine (uses the network)
  check-tags [options]  Check code tags and project-map rules (exits 0, 1 or 2)

Guide: clients/query/GUIDE.md
`;

function version() {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return manifest.version;
}

async function command(file, args) {
    try {
        const { main } = await import(new URL(file, import.meta.url));
        process.exitCode = await main(args);
    } catch (error) {
        process.stderr.write(`arch-engine: ${error.message}\n`);
        process.exitCode = 2;
    }
}

function start() {
    let binary;
    try {
        binary = defaultBinary();
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
        return;
    }
    const child = spawn(binary, process.argv.slice(2), { stdio: 'inherit', shell: false });
    const forwarded = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const forward = (signal) => child.kill(signal);
    for (const signal of forwarded) process.on(signal, forward);
    const stopForwarding = () => forwarded.forEach((signal) => process.removeListener(signal, forward));
    child.on('error', (error) => {
        stopForwarding();
        process.stderr.write(`arch-engine: failed to start ${binary}: ${error.message}\n`);
        process.exitCode = 1;
    });
    child.on('close', (code, signal) => {
        stopForwarding();
        if (signal) process.kill(process.pid, signal);
        else process.exitCode = code ?? 1;
    });
}

const [name, ...args] = process.argv.slice(2);
if (name === undefined) {
    process.stderr.write(USAGE);
    process.exitCode = 1;
} else if (name === '--help' || name === '-h' || name === 'help') {
    process.stdout.write(USAGE);
} else if (name === '--version') {
    process.stdout.write(`${version()}\n`);
} else if (removed.has(name)) {
    process.stderr.write(`arch-engine: ${name} was removed in 0.3.0; stay on the tag v0.2.6 to keep using it.\n`);
    process.exitCode = 2;
} else if (commands.has(name)) {
    command(commands.get(name), args);
} else if (name === 'query') {
    start();
} else {
    process.stderr.write(`arch-engine: unknown command ${JSON.stringify(name)}.\n\n${USAGE}`);
    process.exitCode = 2;
}
