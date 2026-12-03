/** The dashboard page. page.html sits next to this file (the build copies it into dist/). */
import { readFileSync } from "node:fs";

export const PAGE = readFileSync(new URL("./page.html", import.meta.url), "utf8");
