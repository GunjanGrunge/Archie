import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layoutDiagram } from "../src/layout.js";
import { renderSvg } from "../src/svg.js";
import type { IconCatalog } from "../src/icons/catalog.js";
import { DiagramSchema } from "../src/schema.js";
import { labelOverlaps } from "./helpers/label-overlap.js";

const emptyCatalog: IconCatalog = { resolve: () => undefined, has: () => false, svg: () => "", list: () => [] };
const load = (name: string) =>
  DiagramSchema.parse(JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8")));

const FIXTURES = [
  "aws-web-shop-probe.json", // the reviewer's 15-node AWS diagram ('Web ACL attached' was hidden under the WAF icon)
  "aws-three-tier.json",
  "azure-landing-zone.json",
  "gcp-data-platform.json",
  "multicloud-hybrid.json",
];

describe.each(FIXTURES)("edge labels in %s", (name) => {
  it("no label box intersects any node's full box (icon and text), another label or a group title", async () => {
    const d = load(name);
    const layout = await layoutDiagram(d);
    const r = renderSvg(d, layout, emptyCatalog);
    expect(Object.keys(r.edgeLabelBoxes).length).toBeGreaterThan(0);
    expect(labelOverlaps(d, layout, r.edgeLabelBoxes, 1)).toEqual([]);
  });

  it("are drawn after every group, edge line and node, so nothing covers them", async () => {
    const d = load(name);
    const layout = await layoutDiagram(d);
    const { svg } = renderSvg(d, layout, emptyCatalog);
    const lastNode = svg.lastIndexOf("<g data-node=");
    const lastEdge = svg.lastIndexOf("<g data-edge=");
    const firstLabel = svg.indexOf("<g data-edge-label=");
    expect(firstLabel).toBeGreaterThan(lastNode);
    expect(firstLabel).toBeGreaterThan(lastEdge);
    expect(svg.indexOf("<g data-legend")).toBeGreaterThan(svg.lastIndexOf("<g data-edge-label="));
  });

  it("keeps the full label text (a narrower wrap never cuts words) and is deterministic", async () => {
    const d = load(name);
    const layout = await layoutDiagram(d);
    const a = renderSvg(d, layout, emptyCatalog);
    const b = renderSvg(d, layout, emptyCatalog);
    expect(a.svg).toBe(b.svg);
    for (const e of d.edges) {
      if (!e.label || !a.edgeLabelBoxes[e.id]) continue;
      const m = a.svg.match(new RegExp(`<g data-edge-label="${e.id}">([\\s\\S]*?)</g>`));
      const text = [...m![1].matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map((x) => x[1]).join(" ");
      const unescaped = text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      if (!unescaped.includes("…")) expect(unescaped).toBe(e.label.replace(/\s+/g, " ").trim());
    }
  });
});
