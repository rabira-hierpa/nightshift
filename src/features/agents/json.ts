/**
 * Getting a structured answer (a plan, a review) out of agents that can't enforce a JSON Schema
 * the way Claude Code's --json-schema does: Cursor, Codex, and local models that reply in text.
 */

type Schema = { type?: string; required?: readonly string[]; properties?: Record<string, Schema>; items?: Schema; enum?: readonly unknown[] };

/** The prompt suffix that asks for the answer as JSON. */
export function jsonInstructions(schema: object): string {
  return [
    "",
    "## Answer format",
    "Reply with only a JSON object that matches this JSON Schema: no prose before or after, no comments.",
    "```json",
    JSON.stringify(schema, null, 2),
    "```",
  ].join("\n");
}

/** Finds the JSON object in a reply: a ```json block, else the last balanced {...} that parses. */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const fences = [...cleaned.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1]!);
  for (const block of fences.reverse()) {
    const v = tryParse(block);
    if (v !== undefined) return v;
  }
  const candidates = balancedObjects(cleaned);
  for (const c of candidates.reverse()) {
    const v = tryParse(c);
    if (v !== undefined) return v;
  }
  throw new Error(`No JSON object in the reply: ${cleaned.trim().slice(0, 300)}`);
}

function tryParse(s: string): unknown {
  try {
    const v: unknown = JSON.parse(s.trim());
    return typeof v === "object" && v !== null ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Top-level {...} spans, skipping braces inside strings. */
function balancedObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (c === "}" && depth > 0) {
      depth--;
      if (depth === 0) out.push(text.slice(start, i + 1));
    }
  }
  return out;
}

/**
 * Checks the answer against the schema's required keys, types and enums, filling missing optional
 * arrays with [] so a sloppy but usable answer still works. Throws with what is wrong otherwise.
 */
export function conform<T>(value: unknown, schema: object): T {
  const problems: string[] = [];
  const fixed = walk(value, schema as Schema, "answer", problems);
  if (problems.length) throw new Error(`The answer doesn't match the expected format: ${problems.slice(0, 5).join("; ")}`);
  return fixed as T;
}

function walk(value: unknown, schema: Schema, path: string, problems: string[]): unknown {
  if (schema.enum && !schema.enum.includes(value)) {
    problems.push(`${path} must be one of ${schema.enum.join(", ")}`);
    return value;
  }
  switch (schema.type) {
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        problems.push(`${path} must be an object`);
        return value;
      }
      const obj = { ...(value as Record<string, unknown>) };
      for (const key of schema.required ?? []) {
        if (obj[key] === undefined) {
          if (schema.properties?.[key]?.type === "array") obj[key] = [];
          else problems.push(`${path}.${key} is missing`);
        }
      }
      for (const [key, sub] of Object.entries(schema.properties ?? {})) {
        if (obj[key] !== undefined) obj[key] = walk(obj[key], sub, `${path}.${key}`, problems);
      }
      return obj;
    }
    case "array":
      if (!Array.isArray(value)) {
        // A lone string where a list was asked for: wrap it.
        if (typeof value === "string" && schema.items?.type === "string") return [value];
        problems.push(`${path} must be a list`);
        return value;
      }
      return schema.items ? value.map((v, i) => walk(v, schema.items!, `${path}[${i}]`, problems)) : value;
    case "string":
      if (typeof value !== "string") {
        if (typeof value === "number" || typeof value === "boolean") return String(value);
        problems.push(`${path} must be text`);
      }
      return value;
    case "boolean":
      if (typeof value !== "boolean") problems.push(`${path} must be true or false`);
      return value;
    default:
      return value;
  }
}
