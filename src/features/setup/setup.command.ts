/**
 * `nightshift setup`: first-time setup for a new install. Creates the config and .env from the
 * examples, and with --notion-page creates the Tasks board in Notion with every field nightshift uses.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Client } from "@notionhq/client";
import { flag, type Command } from "../../shared/command.js";
import { defaultConfigPath, loadDotEnv } from "../../shared/config.js";

const STATUSES = ["Backlog", "Ready", "Planning", "Coding", "Verifying", "Blocked", "In review", "Done"] as const;

/** A Notion page link or id → the 32-hex page id. */
export function notionPageId(input: string): string {
  const path = input.split(/[?#]/)[0]!.replace(/-/g, "");
  const hex = /([0-9a-f]{32})\/?$/i.exec(path)?.[1];
  if (!hex) throw new Error(`Not a Notion page link or id: ${input}`);
  return hex.toLowerCase();
}

/** The Tasks board's fields. Names must match what board.ts reads and writes. */
export function taskProperties(appNames: string[]): NonNullable<Parameters<Client["databases"]["create"]>[0]["initial_data_source"]>["properties"] {
  const opts = (names: string[]) => names.map((name) => ({ name }));
  return {
    Task: { title: {} },
    ID: { unique_id: { prefix: "NS" } },
    Status: { status: { options: opts([...STATUSES]) } },
    App: { select: { options: opts(appNames) } },
    Priority: { select: { options: opts(["P1", "P2", "P3"]) } },
    Size: { select: { options: opts(["S", "M", "L"]) } },
    "Acceptance criteria": { rich_text: {} },
    "GitHub issue": { url: {} },
    PR: { url: {} },
    Branch: { rich_text: {} },
    "Blocked reason": { rich_text: {} },
    "Run log": { rich_text: {} },
    "Last run": { date: {} },
  };
}

async function setup(argv: string[]): Promise<void> {
  const configPath = defaultConfigPath();
  const root = dirname(configPath);
  const example = (name: string): string => resolve(root, name);

  if (!existsSync(configPath)) {
    copyFileSync(example("nightshift.config.example.json"), configPath);
    console.log(`Created ${configPath}: put your apps (repo paths, GitHub repos, checks) in it.`);
  } else console.log(`Config: ${configPath}`);
  const envPath = resolve(root, ".env");
  if (!existsSync(envPath)) {
    copyFileSync(example(".env.example"), envPath);
    console.log(`Created ${envPath}: paste your Notion integration secret into NOTION_TOKEN.`);
  }

  const page = flag(argv, "notion-page");
  if (page) {
    loadDotEnv(envPath);
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as { notion?: { dataSourceId?: string; tokenEnv?: string }; apps?: { name: string }[] };
    const tokenEnv = raw.notion?.tokenEnv ?? "NOTION_TOKEN";
    const token = process.env[tokenEnv];
    if (!token) throw new Error(`Set ${tokenEnv} in ${envPath} first, and share the page with your integration (••• → Connections).`);
    const notion = new Client({ auth: token });
    const db = await notion.databases.create({
      parent: { type: "page_id", page_id: notionPageId(page) },
      title: [{ type: "text", text: { content: "Tasks" } }],
      initial_data_source: { properties: taskProperties((raw.apps ?? []).map((a) => a.name)) },
    });
    const dataSourceId = "data_sources" in db ? db.data_sources[0]?.id : undefined;
    if (!dataSourceId) throw new Error("Notion created the board but returned no data source id; copy it from the board's ••• → Copy data source ID.");
    raw.notion = { ...raw.notion, dataSourceId };
    writeFileSync(configPath, `${JSON.stringify(raw, null, 2)}\n`);
    console.log(`Created the Tasks board ("${"url" in db ? db.url : dataSourceId}") and saved its id in the config.`);
  } else {
    console.log("To create the Notion board: nightshift setup --notion-page <link to a page shared with your integration>");
  }
  console.log("Then: nightshift install (schedule + dashboard), and nightshift doctor.");
}

export const setupCommand: Command = {
  name: "setup",
  args: "[--notion-page <link>]",
  summary: "First-time setup: config, .env, and (optionally) the Notion Tasks board",
  run: setup,
};
