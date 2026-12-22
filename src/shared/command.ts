/** One `nightshift <name>` subcommand. Each feature exports its own; cli.ts lists them. */
export interface FlagSpec {
  name: string;
  /** true when it takes a value: --name v or --name=v */
  value?: boolean;
}

export interface Command {
  name: string;
  /** Shown after the name in `nightshift help`, e.g. "[--dry-run]". */
  args?: string;
  summary: string;
  /** Every flag this command accepts, without the leading --. --help/-h are always accepted. */
  flags: FlagSpec[];
  /** Names of the positional arguments it accepts, in order (e.g. resume: ["agent"]). Omitted = none. */
  positionals?: string[];
  run(argv: string[]): Promise<void>;
}

/** Value of `--name value` or `--name=value`, if present. */
export function flag(argv: string[], name: string): string | undefined {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = argv[i]!;
  return a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[i + 1];
}

export type ArgvCheck = { kind: "run" } | { kind: "help" } | { kind: "error"; message: string };

export function usage(c: Command): string {
  return `Usage: nightshift ${c.name}${c.args ? " " + c.args : ""}\n  ${c.summary}`;
}

export function checkArgv(c: Command, argv: string[]): ArgvCheck {
  let help = false;
  let error: string | undefined;
  const maxPos = (c.positionals ?? []).length;
  let posCount = 0;
  const fail = (message: string): void => {
    if (!error) error = message;
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--help" || token === "-h") {
      help = true;
      continue;
    }
    if (token.startsWith("--") && token.length > 2) {
      const eq = token.indexOf("=");
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      const inline = eq === -1 ? undefined : token.slice(eq + 1);
      const spec = c.flags.find((f) => f.name === name);
      if (!spec) {
        fail(`unknown option --${name} for ${c.name}`);
        continue;
      }
      if (spec.value) {
        if (inline === undefined) {
          if (i + 1 >= argv.length) fail(`option --${name} for ${c.name} needs a value`);
          else i++;
        }
      } else if (inline !== undefined) {
        fail(`option --${name} for ${c.name} takes no value`);
      }
      continue;
    }
    if (token === "--" || token.startsWith("-")) {
      fail(`unknown option ${token} for ${c.name}`);
      continue;
    }
    posCount++;
    if (posCount > maxPos) fail(`unexpected argument ${token} for ${c.name}`);
  }

  if (help) return { kind: "help" };
  if (error) return { kind: "error", message: error };
  return { kind: "run" };
}

export async function dispatch(
  c: Command,
  argv: string[],
  io: { out: (s: string) => void; err: (s: string) => void } = { out: (s) => console.log(s), err: (s) => console.error(s) },
): Promise<number> {
  const check = checkArgv(c, argv);
  if (check.kind === "help") {
    io.out(usage(c));
    return 0;
  }
  if (check.kind === "error") {
    io.err("nightshift: " + check.message);
    io.err(usage(c));
    return 1;
  }
  await c.run(argv);
  return 0;
}
