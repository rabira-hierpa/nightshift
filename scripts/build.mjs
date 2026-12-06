// Cross-platform build: clean dist, compile TypeScript, copy the dashboard page and its assets.
import { copyFileSync, cpSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
rmSync(join(root, "dist"), { recursive: true, force: true });
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const r = spawnSync(process.execPath, [tsc, "-p", join(root, "tsconfig.json")], { stdio: "inherit" });
if (r.status !== 0) process.exit(r.status ?? 1);
copyFileSync(join(root, "src/features/dashboard/page.html"), join(root, "dist/features/dashboard/page.html"));
cpSync(join(root, "src/features/dashboard/assets"), join(root, "dist/features/dashboard/assets"), { recursive: true });
copyFileSync(join(root, "docs/logo.svg"), join(root, "dist/logo.svg"));
