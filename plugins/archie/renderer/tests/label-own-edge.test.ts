import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layoutDiagram } from "../src/layout.js";
import { renderSvg } from "../src/svg.js";
import type { IconCatalog } from "../src/icons/catalog.js";
import { DiagramSchema } from "../src/schema.js";
import { labelAttachments, misattached } from "./helpers/label-own-edge.js";
import { labelOverlaps } from "./helpers/label-overlap.js";

const emptyCatalog: IconCatalog = { resolve: () => undefined, has: () => false, svg: () => "", list: () => [] };
const here = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const load = (name: string) => DiagramSchema.parse(JSON.parse(readFileSync(here(name), "utf8")));

const DIAGRAMS = [
  "aws-web-shop-probe.json", // 'Encrypts with key' (sec-e-rds-kms) used to be drawn on the ECS -> CloudWatch line
  "live-azure-onboarding.json",
  "live-aws-onboarding.json",
  "azure-landing-zone.json",
  "aws-three-tier.json",
  "gcp-data-platform.json",
  "multicloud-hybrid.json",
];

describe.each(DIAGRAMS)("every edge label is attached to its own edge in %s", (name) => {
  it("lies within 14 px of its own edge polyline, and its centre is nearest to its own edge (ties of 4 px allowed)", async () => {
    const d = load(name);
    const layout = await layoutDiagram(d);
    const r = renderSvg(d, layout, emptyCatalog);
    const att = labelAttachments(layout, r.edgeLabelBoxes);
    const bad = misattached(att);
    if (process.env.LABEL_COUNTS) console.log(`LABEL_COUNTS ${name}: ${att.length} labels, ${bad.length} misattached ${JSON.stringify(bad.map((b) => b.edge))}`);
    expect(att.length).toBeGreaterThan(0);
    expect(bad.map((b) => `${b.edge}: ${b.own.toFixed(1)}px from its edge, nearest ${b.nearest}`)).toEqual([]);
  });

  it("keeps the existing metrics: no label under a node box, group title or another label (1 px tolerance)", async () => {
    const d = load(name);
    const layout = await layoutDiagram(d);
    const r = renderSvg(d, layout, emptyCatalog);
    expect(labelOverlaps(d, layout, r.edgeLabelBoxes, 1)).toEqual([]);
  });

  it("is identical when laid out and rendered again", async () => {
    const d = load(name);
    const a = renderSvg(d, await layoutDiagram(d), emptyCatalog);
    const b = renderSvg(d, await layoutDiagram(d), emptyCatalog);
    expect(a.edgeLabelBoxes).toEqual(b.edgeLabelBoxes);
    expect(a.svg).toBe(b.svg);
  });
});

describe("the probe diagram", () => {
  it("draws 'Encrypts with key' on the RDS to KMS line, not on the ECS to CloudWatch line", async () => {
    const d = load("aws-web-shop-probe.json");
    const layout = await layoutDiagram(d);
    const r = renderSvg(d, layout, emptyCatalog);
    const att = labelAttachments(layout, r.edgeLabelBoxes).find((l) => l.edge === "sec-e-rds-kms");
    expect(att, "label of sec-e-rds-kms").toBeDefined();
    expect(att!.own).toBeLessThanOrEqual(14);
    expect(att!.nearest).toBe("sec-e-rds-kms");
  });
});
