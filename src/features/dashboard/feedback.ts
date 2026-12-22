import type { State } from "../../shared/state.js";
import { DISCUSSIONS_URL } from "../doctor/links.js";
import type { Run } from "./stats.js";

export function feedbackLine(state: State, runs: Run[]): { show: boolean; url: string } {
  return { show: !state.feedbackDismissedAt && runs.some((r) => !!r.prUrl), url: DISCUSSIONS_URL };
}
