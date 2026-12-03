/** Where the launchd jobs live. Override the label prefix with NIGHTSHIFT_LABEL (scripts/install.sh does too). */
import { homedir } from "node:os";
import { join } from "node:path";

export const SCHEDULE_LABEL = process.env.NIGHTSHIFT_LABEL ?? "dev.nightshift.run";
export const DASHBOARD_LABEL = `${SCHEDULE_LABEL}.dashboard`;
export const plistPath = (label: string): string => join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
