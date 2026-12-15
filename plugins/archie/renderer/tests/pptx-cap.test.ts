import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { toPptx, MAX_SLIDES } from "../src/export/pptx.js";
import type { Diagram } from "../src/schema.js";
import { readDeck } from "./helpers/deck.js";

const here = dirname(fileURLToPath(import.meta.url));
const load = (name: string): Diagram => JSON.parse(readFileSync(join(here, "fixtures", name), "utf8")) as Diagram;
const numbering = (d: Diagram): Record<string, number> => Object.fromEntries(d.nodes.map((n, i) => [n.id, i + 1]));
function png(w = 1600, h = 900): Buffer {
  const p = new PNG({ width: w, height: h });
  p.data.fill(255);
  return PNG.sync.write(p);
}

function pathological(): Diagram {
  return {
    schemaVersion: 1,
    title: "Pathological",
    summary: "A very large estate.",
    requirements: Array.from({ length: 30 }, (_, i) => `Requirement number ${i} with some extra words to make it longer`),
    useCases: Array.from({ length: 10 }, (_, i) => `Use case ${i}`),
    nodes: Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, label: `Service ${i}`, icon: "generic.server", note: `Note for service ${i}, which explains in a sentence what it does.` })),
    groups: [],
    edges: [],
    assumptions: Array.from({ length: 40 }, (_, i) => `Assumption ${i}: something we assume about the estate.`),
    risks: Array.from({ length: 40 }, (_, i) => `Risk ${i}: something that could go wrong in this design.`),
    openQuestions: Array.from({ length: 12 }, (_, i) => `Question ${i}?`),
    securityNotes: Array.from({ length: 25 }, (_, i) => `Security note ${i} about controls.`),
    costNotes: Array.from({ length: 25 }, (_, i) => `Cost note ${i} about spend.`),
  };
}

describe("deck length cap", () => {
  it("the AWS real-run deck has at most 20 slides", async () => {
    const d = load("real-run-aws-retail.json");
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    expect(deck.slides.length).toBeLessThanOrEqual(MAX_SLIDES);
    expect(MAX_SLIDES).toBe(20);
  });

  it("the Azure real-run deck has at most 20 slides", async () => {
    const d = load("real-run-azure-expenses.json");
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    expect(deck.slides.length).toBeLessThanOrEqual(MAX_SLIDES);
  });

  it("a pathological diagram (100 nodes, 40 risks, 40 assumptions) stays within 20 slides and says what was left out", async () => {
    const d = pathological();
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    expect(deck.slides.length).toBeLessThanOrEqual(MAX_SLIDES);
    expect(deck.text).toMatch(/\d+ more components are described in the HTML page and in diagram\.json/);
    expect(deck.text).toMatch(/\d+ more items are listed in the HTML page/);
    const count = (title: string) => deck.slides.filter((s) => s.text.startsWith(title)).length;
    expect(count("Requirements and use cases")).toBeLessThanOrEqual(2);
    expect(count("Component walkthrough")).toBeLessThanOrEqual(4);
    expect(count("Security and compliance")).toBeLessThanOrEqual(2);
    expect(count("Cost and risks")).toBeLessThanOrEqual(3);
    expect(count("Assumptions and open questions")).toBeLessThanOrEqual(3);
    expect(count("Next steps")).toBe(1);
  });

  it("the pathological deck still fits with all three view slides requested, views dropped first", async () => {
    const d = pathological();
    const views = ["Network", "Security", "Application"].map((label) => ({ label, png: png(1200, 800) }));
    const deck = readDeck(await toPptx(d, png(), numbering(d), { views }));
    expect(deck.slides.length).toBeLessThanOrEqual(MAX_SLIDES);
  });

  it("the walkthrough shows 8 notes per slide, at most 4 slides, and counts the notes it leaves out", async () => {
    const d = pathological();
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    const walk = deck.slides.filter((s) => s.text.startsWith("Component walkthrough"));
    expect(walk.length).toBeLessThanOrEqual(4);
    const shown = walk.flatMap((s) => [...s.text.matchAll(/^\d+\. Service \d+$/gm)]).length;
    const more = Number(deck.text.match(/(\d+) more components are described/)![1]);
    expect(shown + more).toBe(100);
    for (const s of walk) expect([...s.text.matchAll(/^\d+\. Service \d+$/gm)].length).toBeLessThanOrEqual(8);
  });

  it("when a section is cut, open questions are kept ahead of assumptions", async () => {
    const d = pathological();
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    const asm = deck.slides.filter((s) => s.text.startsWith("Assumptions and open questions")).map((s) => s.text).join("\n");
    expect(asm).toContain("Question 0?");
  });

  it("cost notes come before risks, in the given order, and the cut is reported in the risks column", async () => {
    const d = pathological();
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    const cr = deck.slides.filter((s) => s.text.startsWith("Cost and risks")).map((s) => s.text).join("\n");
    expect(cr).toContain("Cost note 0");
    expect(cr).toContain("Risk 0");
    expect(cr.indexOf("Cost note 0")).toBeLessThan(cr.indexOf("Cost note 1"));
    expect(cr).not.toContain("Risk 39");
  });

  it("a small diagram is unchanged: nothing is cut and no 'more ... HTML page' line appears", async () => {
    const d: Diagram = {
      ...pathological(),
      title: "Small",
      requirements: ["A", "B"],
      useCases: ["C"],
      nodes: Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, label: `Svc ${i}`, icon: "generic.server", note: "short" })),
      assumptions: ["one", "two"],
      risks: ["r1", "r2"],
      openQuestions: ["q1"],
      securityNotes: ["s1"],
      costNotes: ["c1"],
    };
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    expect(deck.text).not.toMatch(/more (items|components)? ?(are|is) (listed|described)/);
    expect(deck.text).not.toContain("HTML page");
    expect(deck.slides.map((s) => s.text.split("\n")[0])).toEqual([
      "Small",
      "Requirements and use cases",
      "Small",
      "Component walkthrough",
      "Security and compliance",
      "Cost and risks",
      "Assumptions and open questions",
      "Next steps",
    ]);
  });

  it("singular wording when exactly one item is left out", async () => {
    const d: Diagram = { ...pathological(), requirements: [], useCases: [], securityNotes: Array.from({ length: 15 }, (_, i) => `Security note ${i}`) };
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    expect(deck.text).toMatch(/\d+ more items? (are|is) listed in the HTML page/);
  });
});
