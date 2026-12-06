/** The dashboard page and its icon. page.html and assets/ sit next to this file (the build copies them into dist/). */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PAGE = readFileSync(new URL("./page.html", import.meta.url), "utf8");

/** Logo: dist/logo.svg when built (published package); else docs/logo.svg for source and tests. */
const logoUrl = (() => {
  const built = new URL("../../logo.svg", import.meta.url);
  if (existsSync(fileURLToPath(built))) return built;
  return new URL("../../../docs/logo.svg", import.meta.url);
})();
export const LOGO_SVG = readFileSync(logoUrl, "utf8");

export interface Asset {
  type: string;
  body: Buffer;
  cache: string;
}

const read = (rel: string) => readFileSync(new URL("./assets/" + rel, import.meta.url));
const JS = "text/javascript; charset=utf-8";

export const ASSETS: Readonly<Record<string, Asset>> = {
  "/assets/dashboard.css": { type: "text/css; charset=utf-8", body: read("dashboard.css"), cache: "no-store" },
  "/assets/shared.js": { type: JS, body: read("shared.js"), cache: "no-store" },
  "/assets/overview.js": { type: JS, body: read("overview.js"), cache: "no-store" },
  "/assets/board.js": { type: JS, body: read("board.js"), cache: "no-store" },
  "/assets/settings.js": { type: JS, body: read("settings.js"), cache: "no-store" },
  "/assets/fonts/inter.woff2": { type: "font/woff2", body: read("fonts/inter.woff2"), cache: "max-age=86400" },
  "/assets/fonts/jetbrains-mono.woff2": { type: "font/woff2", body: read("fonts/jetbrains-mono.woff2"), cache: "max-age=86400" },
};
