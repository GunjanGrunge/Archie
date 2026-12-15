import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const body = (name: string): string => readFileSync(join(root, "agents", `${name}.md`), "utf8");
const SKILL = readFileSync(join(root, "skills", "architect", "SKILL.md"), "utf8");
const REFERENCE = readFileSync(join(root, "skills", "architect", "reference.md"), "utf8");
const THREE = ["network-topology", "identity-security", "compute-data"];

describe("prompt wording: edge and global services are drawn once", () => {
  it.each(THREE)("%s: drawn once by network-topology; two paths get two edges, never two nodes", (name) => {
    const b = body(name);
    expect(b).toMatch(/\*\*Edge and global services are drawn ONCE\.\*\*/);
    for (const s of ["WAF", "CloudFront", "Route 53", "Front Door", "Shield", "DDoS plan"]) expect(b).toContain(s);
    expect(b).toMatch(/exactly once, by network-topology \(`net-`\)/);
    expect(b).toMatch(/two EDGES, never two nodes/);
    expect(b).toContain("`duplicate-node-icon-label");
  });

  it("identity-security and compute-data point at the promised known node instead of drawing a second one", () => {
    for (const n of ["identity-security", "compute-data"]) expect(body(n)).toMatch(/point your edge at the `knownNodes` id the lead promised \(for example `net-waf`/);
    expect(body("network-topology")).toMatch(/with the `net-` id the skeleton promises \(for example `net-waf`\)/);
  });

  it("composer fixes a duplicate shared service mechanically in .fixed.json copies, keeping the owner's node", () => {
    const b = body("composer");
    expect(b).toContain("warning duplicate-node-icon-label <id1>, <id2>");
    expect(b).toMatch(/exit code 0 with a `duplicate-node-icon-label` warning/);
    expect(b).toMatch(/network-topology \(`net-`\), key, secret and identity services to identity-security \(`sec-`\), workloads to compute-data \(`app-`\)/);
    expect(b).toMatch(/repoint every edge of the dropped node to the kept id/);
    expect(b).toMatch(/legitimately different[^.]*leave both and say so in `notes`/);
    expect(b).toMatch(/\.fixed\.json/);
  });

  it("the architect skeleton step promises one net- known node per edge or global service, and reference.md holds the rule", () => {
    expect(SKILL).toMatch(/Promise ONE known node for each edge or global service[^.]*net-waf/);
    expect(REFERENCE).toMatch(/\*\*Edge and global services are drawn once\.\*\*/);
    expect(REFERENCE).toContain("duplicate-node-icon-label <id1>, <id2>");
  });

  it("the skill and reference say the deck has automatic view slides, --view stays a single view, and keep the honesty line", () => {
    expect(SKILL).toMatch(/capped at 20 slides/);
    expect(SKILL).toMatch(/more than 30 nodes[^.]*automatically gets extra diagram slides/);
    expect(SKILL).toMatch(/never call the result client-ready without an architect's tidy-up/);
    expect(REFERENCE).toMatch(/more than 30 nodes, `render` adds a slide for each non-empty view/);
    expect(REFERENCE).toMatch(/`--view` is a single diagram/);
  });
});
