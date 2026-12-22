/** `nightshift icons`: shows each app's logo and puts it on the app's Notion task pages. */
import { createContext } from "../../context.js";
import type { Command } from "../../shared/command.js";
import { syncTaskIcons } from "./icons.js";
import { appIcon } from "./logo.js";

async function icons(argv: string[]): Promise<void> {
  const { cfg, board } = createContext();
  for (const app of cfg.apps) {
    const icon = appIcon(app);
    const shown = !icon ? "none found" : icon.type === "emoji" ? icon.emoji : icon.type === "external" ? icon.url : icon.path;
    console.log(`${app.name}: ${shown}${app.icon ? "" : icon ? " (found in the repo)" : ""}`);
  }
  if (argv.includes("--list")) return;
  const r = await syncTaskIcons(cfg, board, { force: argv.includes("--force") });
  console.log(r.updated.length ? `Set the icon on ${r.updated.length} task page(s): ${r.updated.join(", ")}` : "Every task page already has its app's icon.");
  for (const s of r.skipped) console.log(`${s.app}: ${s.why}`);
}

export const iconsCommand: Command = {
  name: "icons",
  args: "[--list] [--force]",
  summary: "Put each app's logo on its Notion task pages (runs every tick too)",
  flags: [{ name: "list" }, { name: "force" }],
  run: icons,
};
