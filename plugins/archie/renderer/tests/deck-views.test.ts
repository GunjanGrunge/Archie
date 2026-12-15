import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { main } from "../src/cli.js";
import { toPptx } from "../src/export/pptx.js";
import type { Diagram } from "../src/schema.js";
import { filterDiagramByView } from "../src/view.js";
import { readDeck } from "./helpers/deck.js";
import { iconIdsOf, writeStubIconCache } from "./helpers/stub-icons.js";

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name: string) => join(here, "fixtures", name);
const AWS = JSON.parse(readFileSync(fx("real-run-aws-retail.json"), "utf8")) as Diagram;
const AZURE_LZ = JSON.parse(readFileSync(fx("azure-landing-zone.json"), "utf8")) as Diagram;

let base: string;
let cache: string;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ca views "));
  cache = join(base, "cache");
  writeStubIconCache(cache, [...iconIdsOf(AWS), ...iconIdsOf(AZURE_LZ)]);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

let k = 0;
async function renderPptx(file: string, extra: string[] = []) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const err: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(a.join(" ")));
  const out = join(base, `out${k++}`);
  mkdirSync(out, { recursive: true });
  const code = await main(["render", file, "--formats", "pptx", "--out", out, "--cache-dir", cache, ...extra]);
  const files = readdirSync(out).filter((f) => f.endsWith(".pptx"));
  return { code, err, deck: files.length ? readDeck(readFileSync(join(out, files[0]))) : undefined };
}

describe("view slides in the deck", () => {
  it(
    "a large prefixed diagram gets the full diagram slide plus one slide per non-empty view, each with one correctly proportioned picture",
    async () => {
      expect(AWS.nodes.length).toBeGreaterThan(30);
      const expected = (["net", "sec", "app"] as const).filter((v) => filterDiagramByView(AWS, [v]).nodes.length >= 3);
      expect(expected.length).toBe(3);
      const r = await renderPptx(fx("real-run-aws-retail.json"));
      expect(r.code, r.err.join("\n")).toBe(0);
      const deck = r.deck!;
      const pics = deck.slides.filter((s) => s.pictures > 0);
      expect(pics.length).toBe(1 + expected.length);
      for (const s of pics) {
        expect(s.pictures).toBe(1);
        expect(s.placedRatios[0]).toBeCloseTo(s.mediaRatios[0], 1);
      }
      const titles = pics.map((s) => s.text.split("\n")[0]);
      expect(titles[0]).toBe(AWS.title);
      expect(titles.slice(1)).toEqual([`${AWS.title} (Network view)`, `${AWS.title} (Security view)`, `${AWS.title} (Application view)`]);
      // the views come right after the full diagram slide, and the deck stays within the cap
      const first = deck.slides.findIndex((s) => s.pictures > 0);
      expect(deck.slides.slice(first, first + 4).every((s) => s.pictures === 1)).toBe(true);
      expect(deck.slides.length).toBeLessThanOrEqual(20);
    },
    120_000,
  );

  it(
    "a large diagram without specialist prefixes (Azure landing zone, 42 nodes) gets only the full slide, without an error",
    async () => {
      expect(AZURE_LZ.nodes.length).toBeGreaterThan(30);
      const r = await renderPptx(fx("azure-landing-zone.json"));
      expect(r.code, r.err.join("\n")).toBe(0);
      expect(r.deck!.slides.filter((s) => s.pictures > 0).length).toBe(1);
    },
    120_000,
  );

  it(
    "a diagram with 30 nodes or fewer gets no view slides",
    async () => {
      const nodes = AWS.nodes.slice(0, 30);
      const ids = new Set(nodes.map((n) => n.id));
      const small: Diagram = {
        ...AWS,
        nodes,
        groups: [],
        edges: AWS.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
      };
      const dir = mkdtempSync(join(base, "small "));
      const file = join(dir, "small.json");
      writeFileSync(file, JSON.stringify(small));
      const r = await renderPptx(file);
      expect(r.code, r.err.join("\n")).toBe(0);
      expect(r.deck!.slides.filter((s) => s.pictures > 0).length).toBe(1);
    },
    120_000,
  );

  it(
    "--view renders a single view: one diagram slide, no extra view slides",
    async () => {
      const r = await renderPptx(fx("real-run-aws-retail.json"), ["--view", "net"]);
      expect(r.code, r.err.join("\n")).toBe(0);
      expect(r.deck!.slides.filter((s) => s.pictures > 0).length).toBe(1);
    },
    120_000,
  );

  it("toPptx adds the given views right after the full diagram slide and keeps each picture's proportions", async () => {
    const p = (w: number, h: number) => {
      const img = new PNG({ width: w, height: h });
      img.data.fill(255);
      return PNG.sync.write(img);
    };
    const d: Diagram = { ...AWS, nodes: AWS.nodes.slice(0, 3), groups: [], edges: [], risks: [], assumptions: [], openQuestions: [], costNotes: [], securityNotes: [], requirements: [], useCases: [] };
    const deck = readDeck(await toPptx(d, p(2000, 1000), {}, { views: [{ label: "Network", png: p(1000, 1000) }, { label: "Security", png: p(3000, 1000) }] }));
    const pics = deck.slides.filter((s) => s.pictures > 0);
    expect(pics.map((s) => s.text.split("\n")[0])).toEqual([d.title, `${d.title} (Network view)`, `${d.title} (Security view)`]);
    expect(pics.map((s) => Number(s.mediaRatios[0].toFixed(2)))).toEqual([2, 1, 3]);
    for (const s of pics) expect(s.placedRatios[0]).toBeCloseTo(s.mediaRatios[0], 1);
  });
});
