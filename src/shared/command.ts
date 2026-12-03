/** One `nightshift <name>` subcommand. Each feature exports its own; cli.ts lists them. */
export interface Command {
  name: string;
  /** Shown after the name in `nightshift help`, e.g. "[--dry-run]". */
  args?: string;
  summary: string;
  run(argv: string[]): Promise<void>;
}

/** Value of `--name value` or `--name=value`, if present. */
export function flag(argv: string[], name: string): string | undefined {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = argv[i]!;
  return a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[i + 1];
}
