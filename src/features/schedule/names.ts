/** Names of the scheduled jobs. Override the prefix with NIGHTSHIFT_LABEL or `nightshift install --label`. */
export const DEFAULT_LABEL = "dev.nightshift.run";
export const SCHEDULE_LABEL = process.env.NIGHTSHIFT_LABEL ?? DEFAULT_LABEL;
export const dashboardLabel = (label: string): string => `${label}.dashboard`;
/** Labels used by older installs, removed on install so nothing runs twice. */
export const LEGACY_LABELS = ["com.rzcodes.nightshift"];
