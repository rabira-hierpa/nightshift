/**
 * The tools a local model gets: look around the repo, and (when coding) change it and run commands.
 * Every path is checked to stay inside the task's worktree, and .git is off limits.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { agentEnv, run, runShell, tail } from "../../shared/proc.js";

export interface ToolContext {
  cwd: string;
  write: boolean;
}

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: object };
}

const str = (description: string) => ({ type: "string", description });
const int = (description: string) => ({ type: "integer", description });

const READ_TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List files in the repository (git-tracked and new files, ignoring .gitignore'd ones).",
      parameters: { type: "object", properties: { path: str("Folder to list, relative to the repo root. Default: the whole repo.") } },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file. Lines are numbered. Large files: read a range.",
      parameters: { type: "object", required: ["path"], properties: { path: str("File path relative to the repo root."), start_line: int("First line, from 1."), end_line: int("Last line.") } },
    },
  },
  {
    type: "function",
    function: {
      name: "search",
      description: "Search file contents with a regular expression (git grep). Returns file:line:text.",
      parameters: { type: "object", required: ["pattern"], properties: { pattern: str("Extended regular expression."), path: str("Limit to this folder or file.") } },
    },
  },
];

const WRITE_TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a file with the full content given.",
      parameters: { type: "object", required: ["path", "content"], properties: { path: str("File path relative to the repo root."), content: str("The whole new file content.") } },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace one exact piece of text in a file. old_text must appear exactly once; include enough surrounding lines to make it unique.",
      parameters: { type: "object", required: ["path", "old_text", "new_text"], properties: { path: str("File path relative to the repo root."), old_text: str("Exact text to replace."), new_text: str("Replacement text.") } },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Run a shell command in the repo root (tests, type checks, linters, package installs). Returns the exit code and the end of the output.",
      parameters: { type: "object", required: ["command"], properties: { command: str("The command line.") } },
    },
  },
];

export function toolSpecs(write: boolean): ToolSpec[] {
  return write ? [...READ_TOOLS, ...WRITE_TOOLS] : READ_TOOLS;
}

/** Resolves a path the model gave and refuses anything outside the worktree or inside .git. */
export function safePath(cwd: string, p: unknown): string {
  if (typeof p !== "string" || !p.trim()) throw new Error("path is required");
  const root = realpathSync(cwd);
  const abs = resolve(root, p.trim());
  const rel = relative(root, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${p} is outside the repository`);
  if (rel.split(sep)[0] === ".git") throw new Error(".git is off limits");
  // Follow symlinks on the nearest existing ancestor: a link must not lead out of the repo.
  let probe = abs;
  while (!existsSync(probe) && probe !== root) probe = dirname(probe);
  const real = realpathSync(probe);
  const realRel = relative(root, real);
  if (realRel.startsWith("..") || isAbsolute(realRel)) throw new Error(`${p} points outside the repository`);
  return abs;
}

const MAX_READ_LINES = 400;
const MAX_READ_BYTES = 60_000;

/** Runs one tool call. Errors come back as text, so the model can correct itself. */
export async function runTool(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    switch (name) {
      case "list_files": {
        const path = args.path ? relative(ctx.cwd, safePath(ctx.cwd, args.path)) || "." : ".";
        const r = await run("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", path], { cwd: ctx.cwd, timeoutMs: 30_000 });
        const files = r.stdout.split("\n").filter(Boolean);
        return files.length > 500 ? `${files.slice(0, 500).join("\n")}\n… ${files.length - 500} more; list a subfolder.` : files.join("\n") || "(no files)";
      }
      case "read_file": {
        const abs = safePath(ctx.cwd, args.path);
        if (!existsSync(abs)) return `Error: ${String(args.path)} does not exist.`;
        if (statSync(abs).isDirectory()) return `Error: ${String(args.path)} is a folder; use list_files.`;
        const lines = readFileSync(abs, "utf8").split("\n");
        const start = Math.max(1, Number(args.start_line) || 1);
        const end = Math.min(lines.length, Number(args.end_line) || start + MAX_READ_LINES - 1);
        let out = "";
        for (let i = start; i <= end; i++) {
          const line = `${i}\t${lines[i - 1]}\n`;
          if (out.length + line.length > MAX_READ_BYTES) {
            out += `… stopped at line ${i - 1}; read from start_line=${i}.\n`;
            return out;
          }
          out += line;
        }
        if (end < lines.length) out += `… ${lines.length - end} more lines; read from start_line=${end + 1}.\n`;
        return out || "(empty file)";
      }
      case "search": {
        if (typeof args.pattern !== "string" || !args.pattern) return "Error: pattern is required.";
        const where = args.path ? [relative(ctx.cwd, safePath(ctx.cwd, args.path)) || "."] : [];
        const r = await run("git", ["grep", "--untracked", "-n", "-I", "-E", "-e", args.pattern, "--", ...where], { cwd: ctx.cwd, timeoutMs: 30_000 });
        if (r.code === 1) return "No matches.";
        if (r.code !== 0) return `Error: ${r.stderr.trim()}`;
        const hits = r.stdout.split("\n").filter(Boolean).map((l) => (l.length > 300 ? `${l.slice(0, 300)}…` : l));
        return hits.length > 200 ? `${hits.slice(0, 200).join("\n")}\n… ${hits.length - 200} more; narrow the search.` : hits.join("\n");
      }
      case "write_file": {
        if (!ctx.write) return "Error: this is a read-only run.";
        if (typeof args.content !== "string") return "Error: content is required.";
        const abs = safePath(ctx.cwd, args.path);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, args.content);
        return `Wrote ${String(args.path)} (${args.content.replace(/\n$/, "").split("\n").length} lines).`;
      }
      case "edit_file": {
        if (!ctx.write) return "Error: this is a read-only run.";
        const abs = safePath(ctx.cwd, args.path);
        if (!existsSync(abs)) return `Error: ${String(args.path)} does not exist; use write_file to create it.`;
        if (typeof args.old_text !== "string" || typeof args.new_text !== "string" || !args.old_text) return "Error: old_text and new_text are required.";
        const text = readFileSync(abs, "utf8");
        const count = text.split(args.old_text).length - 1;
        if (count === 0) return "Error: old_text was not found. Read the file again and copy the text exactly, including indentation.";
        if (count > 1) return `Error: old_text appears ${count} times; include more surrounding lines so it is unique.`;
        writeFileSync(abs, text.replace(args.old_text, () => args.new_text as string));
        return `Edited ${String(args.path)}.`;
      }
      case "run_command": {
        if (!ctx.write) return "Error: this is a read-only run.";
        if (typeof args.command !== "string" || !args.command.trim()) return "Error: command is required.";
        const r = await runShell(args.command, { cwd: ctx.cwd, env: agentEnv("local"), timeoutMs: 10 * 60_000 });
        return `exit ${r.timedOut ? "timeout (10 min)" : r.code}\n${tail(`${r.stdout}\n${r.stderr}`.trim(), 6000)}`;
      }
      default:
        return `Error: unknown tool ${name}.`;
    }
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}
