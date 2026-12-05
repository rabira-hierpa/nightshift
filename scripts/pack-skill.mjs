import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { packSkill } = await import(pathToFileURL(join(root, "dist/features/skill/pack.js")).href);
const out = join(root, "dist/nightshift-skill.zip");
const entries = packSkill(join(root, "skill"), out);
console.log(out);
for (const e of entries) console.log(`  ${e}`);
