// @feature code-tags-and-map-linking

import { checkTagRules } from './tag-rules.mjs';

const OPTIONS = new Map([
    ['--repo', 'repo'],
    ['--base', 'base'],
    ['--head', 'head'],
    ['--map-dir', 'mapDir'],
    ['--tags-file', 'tagsFile'],
]);
const REQUIRED = ['--repo', '--base', '--head'];
const USAGE = `arch-engine check-tags — check code tags and project-map rules

  arch-engine check-tags --repo DIR --base REV --head REV [options]

--repo path       Repository to check (required)
--base revision   Base commit to compare against (required)
--head revision   Revision, :staged or :working to check (required)
--tags-file path  Tags file inside the repository (default: .archlens/tags.yaml)
--map-dir path    Project map folder inside the repository (default: .archlens/project-map)
--help            Print this help

Exits 0 when clean, 1 on a violation, 2 when something is unknown or failed.
`;

function parseOptions(args) {
    if (!Array.isArray(args)) throw new TypeError('Options must be an array.');
    const options = {};
    for (let i = 0; i < args.length; i++) {
        const option = args[i];
        const name = OPTIONS.get(option);
        if (!name) throw new Error(`Unknown option ${JSON.stringify(option)}.`);
        if (options[name] !== undefined) throw new Error(`Option ${option} may only be provided once.`);
        const value = args[i + 1];
        if (typeof value !== 'string' || !value || value.startsWith('--'))
            throw new Error(`Missing value for ${option}.`);
        options[name] = value;
        i++;
    }
    for (const option of REQUIRED) {
        if (options[OPTIONS.get(option)] === undefined) throw new Error(`Missing required option ${option}.`);
    }
    return options;
}

const messageOf = (error) => (error instanceof Error ? error.message : String(error));

// @topic query-engine-evaluation
export async function main(args) {
    if (Array.isArray(args) && (args.includes('--help') || args.includes('-h'))) {
        process.stdout.write(USAGE);
        return 0;
    }
    let options;
    try {
        options = parseOptions(args);
    } catch (error) {
        process.stderr.write(`arch-engine check-tags: ${messageOf(error)}\n`);
        return 2;
    }
    try {
        const report = await checkTagRules(options);
        process.stdout.write(`${JSON.stringify(report)}\n`);
        if (report.status === 'clean') return 0;
        if (report.status === 'violation') return 1;
        return 2;
    } catch (error) {
        process.stderr.write(`arch-engine check-tags: ${messageOf(error)}\n`);
        return 2;
    }
}
