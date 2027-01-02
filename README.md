# arch-engine

**Reads a repository state and answers questions about it: code, changes, history, measurements, tags and rules.**

It is built for coding agents and architecture checks. A query is a list of steps over one commit, the staged files or the files on disk. The engine never runs the code it reads. When it cannot see something, it usually says so instead of returning a confident zero, with [eleven known cases](clients/query/GUIDE.md#15-empty-answers-that-give-no-reason) where an empty answer carries no reason.

## Install

One archive holds the client, the guide, the program and the licences of what the program contains. Each [release](https://github.com/IvanZatravkin/arch-engine/releases) has it attached; npm has no package. It needs Node 22.20 or newer and runs on Linux x64 with glibc 2.35 or newer.

```sh
pnpm add ./arch-engine-<version>.tgz
```

Run this inside a folder with a `package.json`; the example below uses ES modules (`.mjs` or `"type": "module"`).

## Ask

```js
import { query, rule, run } from 'arch-engine/query';

const reply = await run({ repo: '/path/to/repo', head: 'HEAD' }, [
    { id: 'imports', query: query().files('src/viewer/**/*.ts').imports() },
]);

const verdict = rule(
    reply.results,
    ([imports]) => imports.items.some((item) => item.location.file.startsWith('src/cli/')),
    'The viewer runs in a browser.',
    'Move the import out of src/cli.',
);
console.log(verdict.status); // clean, violation or unknown
```

`unknown` means that something the rule needs could not be read; `verdict.results` names it.

From a shell, `arch-engine --help` lists every command and `arch-engine query --help` lists every query option.

## Commands

- `arch-engine query --help`: every query option.
- `arch-engine model get`: fetches the meaning model once per machine. It is the only command that uses the network, and it sends no project data.
- `arch-engine check-tags --repo DIR --base REV --head REV [--tags-file PATH] [--map-dir DIR]`: exits 0 when clean, 1 on a violation, 2 when something is unknown or failed. Run `arch-engine check-tags --help` for its flags; if the default `.archlens/tags.yaml` and `.archlens/project-map` are absent, it exits 0 with `checked: 0` and a `note` saying nothing is set up.

## Abilities

- Saved answers: a repeated question reads its saved copy when nothing it depends on has changed.
- Search by meaning: `near` ranks rows by meaning or by words, and works without the model. A program that builds on the crates leaves it out with `default-features = false` on `arch-engine-host`.
- Python: tags, exports with their users, coverage and tests per function, and profile samples per function.
- Git history per landing: the files each landing changed, with renames.
- Builds: which files each build compiled.
- Rust paths written in full count as links, and so do the cycles they form.

- [Guide](clients/query/GUIDE.md): questions by topic, with examples.
- [Contract](clients/query/CONTRACT.md): the exchange with the program, field by field.
- [`skills/code-tags`](skills/code-tags/SKILL.md): a skill for agents that tag and check exports.

## Versions

From 0.3.0 this is the engine written in Rust. It is a different program with a different interface: the TypeScript modules of 0.2.x (`arch-engine/engine`, `/gate`, `/querying` and the others) are gone, and so are rules written for them. The engine written in TypeScript stays available as 0.2.x (tag `v0.2.6`) and gets repairs only.

## Other entries

`./boundaries`, `./boundaries/*`, `./source-size`, `./source-size/*` and `./notices/*` are the checks this repository runs on itself: crate boundaries, file and function sizes, licence notices. Programs that build on the crates use them too. They are internal: a new version may change them without notice. They need the optional peer dependencies. The size check needs TypeScript 7.1 or newer and `python3`.

## Work on it

The package holds only what runs. Sources, tests and the scripts below are in the [repository](https://github.com/IvanZatravkin/arch-engine); in a checkout of it:

```sh
pnpm install --frozen-lockfile
cargo fetch --locked
node scripts/check.cjs   # format, lints, sizes, boundaries, notices, all tests, tags
node scripts/pack.cjs    # the archive, in out/
```

MIT licence.
