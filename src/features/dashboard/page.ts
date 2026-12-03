/** The dashboard page and its icon. page.html sits next to this file (the build copies it into dist/). */
import { readFileSync } from "node:fs";

export const PAGE = readFileSync(new URL("./page.html", import.meta.url), "utf8");

/** The project logo, docs/logo.svg: three levels up from both src/features/dashboard and dist/features/dashboard. */
export const LOGO_SVG = readFileSync(new URL("../../../docs/logo.svg", import.meta.url), "utf8");
