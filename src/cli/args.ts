/** Purpose: Parse the flags the commands share: valued options, switches and positional arguments, rejecting anything else. */
export class UsageError extends Error {}

export interface Flags {
  readonly values: ReadonlyMap<string, string>;
  readonly switches: ReadonlySet<string>;
  readonly positional: readonly string[];
}

export const parseFlags = (argv: readonly string[], valued: readonly string[], switches: readonly string[]): Flags => {
  const values = new Map<string, string>();
  const on = new Set<string>();
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (switches.includes(argument)) on.add(argument);
    else if (valued.includes(argument)) {
      const value = argv[index + 1];
      if (value === undefined || (value.startsWith("--") && value !== "--")) throw new UsageError(`${argument} needs a value.`);
      values.set(argument, value);
      index += 1;
    } else if (argument.startsWith("--")) throw new UsageError(`Unknown option ${argument}.`);
    else positional.push(argument);
  }
  if (values.has("--rev") && values.has("--dir")) throw new UsageError("Use --rev or --dir, not both.");
  return { positional, switches: on, values };
};

export const nonNegative = (flags: Flags, name: string, fallback: number): number => {
  const raw = flags.values.get(name);
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new UsageError(`${name} must be a non-negative integer.`);
  return value;
};
