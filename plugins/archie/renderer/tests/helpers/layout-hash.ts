// Run in a separate process by layout.test.ts: prints a hash of the fixture layout and of a random 120-node
// layout, so that two processes can be compared (determinism must not depend on process state).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layoutDiagram } from "../../src/layout.js";
import { DiagramSchema } from "../../src/schema.js";
import { randomFlat } from "./random-diagrams.js";

const fixture = DiagramSchema.parse(
  JSON.parse(readFileSync(fileURLToPath(new URL("../fixtures/azure-landing-zone.json", import.meta.url)), "utf8")),
);
const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);
console.log(JSON.stringify({ fixture: hash(await layoutDiagram(fixture)), random120: hash(await layoutDiagram(randomFlat(6, 20, 100, 7))) }));
