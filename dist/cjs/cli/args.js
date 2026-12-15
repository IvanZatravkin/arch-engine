"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.nonNegative = exports.parseFlags = exports.UsageError = void 0;
/** Purpose: Parse the flags the commands share: valued options, switches and positional arguments, rejecting anything else. */
class UsageError extends Error {
}
exports.UsageError = UsageError;
const parseFlags = (argv, valued, switches) => {
    const values = new Map();
    const on = new Set();
    const positional = [];
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (switches.includes(argument))
            on.add(argument);
        else if (valued.includes(argument)) {
            const value = argv[index + 1];
            if (value === undefined || (value.startsWith("--") && value !== "--"))
                throw new UsageError(`${argument} needs a value.`);
            values.set(argument, value);
            index += 1;
        }
        else if (argument.startsWith("--"))
            throw new UsageError(`Unknown option ${argument}.`);
        else
            positional.push(argument);
    }
    if (values.has("--rev") && values.has("--dir"))
        throw new UsageError("Use --rev or --dir, not both.");
    return { positional, switches: on, values };
};
exports.parseFlags = parseFlags;
const nonNegative = (flags, name, fallback) => {
    const raw = flags.values.get(name);
    const value = raw === undefined ? fallback : Number(raw);
    if (!Number.isInteger(value) || value < 0)
        throw new UsageError(`${name} must be a non-negative integer.`);
    return value;
};
exports.nonNegative = nonNegative;
