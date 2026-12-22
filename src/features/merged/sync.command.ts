/** `nightshift sync`: moves tasks whose PR you merged to Done, now, without waiting for the next run. */
import { createContext } from "../../context.js";
import type { Command } from "../../shared/command.js";
import { syncMergedPullRequests } from "./merged.js";

async function sync(): Promise<void> {
  const { cfg, board, store } = createContext();
  const r = await syncMergedPullRequests(cfg, board, store, (m) => store.log(m));
  if (!r.done.length && !r.blocked.length && !r.autoMerged.length) console.log(`Checked ${r.checked} PR(s); nothing merged or closed since last time.`);
  if (r.autoMerged.length) console.log(`Auto-merge enabled: ${r.autoMerged.join(", ")}`);
  if (r.issuesClosed.length) console.log(`Closed issues: ${r.issuesClosed.join(", ")}`);
  if (r.unknown.length) console.log(`Couldn't read the PR of ${r.unknown.join(", ")}: is \`gh\` signed in (\`gh auth status\`)?`);
}

export const syncCommand: Command = {
  name: "sync",
  summary: "Move tasks whose PR was merged to Done (each run does this too)",
  flags: [],
  run: () => sync(),
};
