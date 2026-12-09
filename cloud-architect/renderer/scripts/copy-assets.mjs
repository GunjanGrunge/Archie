// Copies the JSON data files that src/ reads at runtime next to the compiled output in dist/.
import { cpSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
for (const file of ["icons/sources.json", "icons/aliases.json"]) {
  cpSync(`${root}src/${file}`, `${root}dist/${file}`);
}
