import { describe, it, expect } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { PNG } from "pngjs";
import { toPptx } from "../src/export/pptx.js";
import { toPng } from "../src/export/png.js";
import { layoutDiagram } from "../src/layout.js";
import { renderSvg } from "../src/svg.js";
import { buildCatalog, defaultAliasesPath } from "../src/icons/catalog.js";
import { DiagramSchema, type Diagram } from "../src/schema.js";

const here = dirname(fileURLToPath(import.meta.url));

function makePng(w = 1600, h = 900): Buffer {
  const p = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const inRect = x > w / 4 && x < (3 * w) / 4 && y > h / 4 && y < (3 * h) / 4;
      p.data[i] = inRect ? 0 : 255;
      p.data[i + 1] = inRect ? 120 : 255;
      p.data[i + 2] = inRect ? 212 : 255;
      p.data[i + 3] = 255;
    }
  return PNG.sync.write(p);
}

function base(over: Partial<Diagram> = {}): Diagram {
  return {
    schemaVersion: 1,
    title: "Orders platform",
    summary: "A small web tier with a database.",
    requirements: ["Highly available"],
    useCases: ["Place an order"],
    nodes: [
      { id: "a", label: "Web", icon: "x", note: "Serves traffic" },
      { id: "b", label: "DB", icon: "x" },
    ],
    groups: [],
    edges: [],
    assumptions: [],
    risks: [],
    openQuestions: [],
    securityNotes: [],
    costNotes: [],
    ...over,
  };
}

const NUM = { a: 1, b: 2 };

interface Slides {
  files: Record<string, Uint8Array>;
  names: string[];
}

function slides(buf: Buffer): Slides {
  const files = unzipSync(new Uint8Array(buf));
  const names = Object.keys(files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((x, y) => parseInt(x.match(/(\d+)\.xml/)![1]) - parseInt(y.match(/(\d+)\.xml/)![1]));
  return { files, names };
}
const xml = (s: Slides, n: string) => strFromU8(s.files[n]);
const texts = (s: Slides) => s.names.map((n) => xml(s, n));

describe("toPptx", () => {
  const png = makePng();

  it("emits the expected slides for a minimal diagram and every slide XML is well-formed", async () => {
    const s = slides(await toPptx(base(), png, NUM));
    // title, requirements, diagram, walkthrough
    expect(s.names).toHaveLength(4);
    for (const n of s.names) expect(XMLValidator.validate(xml(s, n))).toBe(true);
  });

  it("includes all optional slides when their sources are non-empty", async () => {
    const d = base({
      securityNotes: ["Use private endpoints"],
      costNotes: ["About 500 per month"],
      risks: ["Single region"],
      assumptions: ["Traffic under 100 rps"],
      openQuestions: ["Which region?"],
    });
    const s = slides(await toPptx(d, png, NUM));
    // title, req, diagram, walkthrough, security, cost+risks, assumptions, next steps
    expect(s.names).toHaveLength(8);
    const all = texts(s).join("\n");
    expect(all).toContain("Resolve: Which region?");
    expect(all).toContain("Mitigate: Single region");
  });

  it("omits the cost and risks slide when both lists are empty", async () => {
    const s = slides(await toPptx(base({ securityNotes: ["x"] }), png, NUM));
    expect(texts(s).join("\n")).not.toMatch(/Cost and risks/);
    const s2 = slides(await toPptx(base({ risks: ["r"] }), png, NUM));
    expect(texts(s2).join("\n")).toMatch(/Cost and risks/);
  });

  it("omits the requirements slide when requirements and use cases are empty", async () => {
    const s = slides(await toPptx(base({ requirements: [], useCases: [] }), png, NUM));
    expect(s.names).toHaveLength(3);
  });

  it("splits 20 component notes into exactly 3 walkthrough slides ordered by number", async () => {
    const nodes = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, label: `Node${i}`, icon: "x", note: `Note${i}` }));
    const numbering: Record<string, number> = {};
    // reverse numbering so ordering by number is observable
    nodes.forEach((n, i) => (numbering[n.id] = 20 - i));
    const s = slides(await toPptx(base({ nodes }), png, numbering));
    const walk = texts(s).filter((t) => /Node\d+/.test(t));
    expect(walk).toHaveLength(3);
    expect(s.names).toHaveLength(6);
    expect(walk[0]).toContain("Component walkthrough");
    expect(walk[1]).toContain("Component walkthrough (cont.)");
    // first slide holds numbers 1..8, i.e. Node19 first
    expect(walk[0].indexOf("Node19")).toBeGreaterThan(-1);
    expect(walk[0].indexOf("Node19")).toBeLessThan(walk[0].indexOf("Node18"));
    expect(walk[0]).not.toMatch(/Node11</);
    for (const t of walk) expect((t.match(/Node\d+/g) ?? []).length).toBeLessThanOrEqual(8);
  });

  it("lists nodes without a note by label only", async () => {
    const s = slides(await toPptx(base(), png, NUM));
    const t = texts(s).join("\n");
    expect(t).toContain("1. Web");
    expect(t).toContain("Serves traffic");
    expect(t).toContain("2. DB");
  });

  it("puts exactly one image on the diagram slide and embeds the PNG bytes unchanged", async () => {
    const s = slides(await toPptx(base(), png, NUM));
    const withPic = s.names.filter((n) => xml(s, n).includes("<p:pic>"));
    expect(withPic).toHaveLength(1);
    const x = xml(s, withPic[0]);
    expect((x.match(/<p:pic>/g) ?? []).length).toBe(1);
    const rels = xml(s, withPic[0].replace("slides/", "slides/_rels/") + ".rels");
    const media = rels.match(/Target="\.\.\/media\/([^"]+\.png)"/);
    expect(media).not.toBeNull();
    expect(Buffer.from(s.files[`ppt/media/${media![1]}`]).equals(png)).toBe(true);
  });

  it("continues a 25-item requirements list onto a second slide", async () => {
    const requirements = Array.from({ length: 25 }, (_, i) => `Requirement ${i}`);
    const s = slides(await toPptx(base({ requirements, useCases: [] }), png, NUM));
    const t = texts(s);
    const reqSlides = t.filter((x) => /Requirement \d+/.test(x));
    expect(reqSlides.length).toBeGreaterThanOrEqual(2);
    expect(reqSlides[1]).toContain("(cont.)");
    for (const r of reqSlides) expect((r.match(/Requirement \d+/g) ?? []).length).toBeLessThanOrEqual(7);
    expect(t.join("")).toContain("Requirement 24");
  });

  it("splits very long items rather than stacking them on one slide", async () => {
    const long = "word ".repeat(120).trim();
    const requirements = [long, long, long, long];
    const s = slides(await toPptx(base({ requirements, useCases: [] }), png, NUM));
    expect(texts(s).filter((x) => x.includes("word word")).length).toBeGreaterThanOrEqual(2);
  });

  it("escapes markup characters and keeps CJK/accents", async () => {
    const d = base({
      title: 'A & B <x> "q"',
      requirements: ["Café résumé 日本語 中文 & <b>"],
      nodes: [{ id: "a", label: 'Ünï <svc> & "co"', icon: "x", note: "注意 & <note>" }],
    });
    const s = slides(await toPptx(d, png, { a: 1 }));
    for (const n of s.names) expect(XMLValidator.validate(xml(s, n))).toBe(true);
    const parser = new XMLParser({ ignoreAttributes: true, processEntities: true });
    const flat = s.names.map((n) => JSON.stringify(parser.parse(xml(s, n)))).join("\n");
    expect(flat).toContain('A & B <x> \\"q\\"');
    expect(flat).toContain("Café résumé 日本語 中文 & <b>");
    expect(flat).toContain('Ünï <svc> & \\"co\\"');
    expect(flat).toContain("注意 & <note>");
  });

  it("uses the 16:9 wide layout and Calibri", async () => {
    const s = slides(await toPptx(base(), png, NUM));
    const pres = strFromU8(s.files["ppt/presentation.xml"]);
    expect(pres).toMatch(/<p:sldSz cx="12192000" cy="6858000"/);
    expect(texts(s).join("")).toContain("Calibri");
  });

  it("real pipeline: image slide keeps the PNG aspect ratio, inside the slide", async () => {
    const raw = JSON.parse(readFileSync(join(here, "fixtures", "nested.json"), "utf8"));
    const d = DiagramSchema.parse(raw);
    const catalog = buildCatalog(join(here, "fixtures", "packs"), defaultAliasesPath());
    const layout = await layoutDiagram(d);
    const realPng = await toPng(renderSvg(d, layout, catalog).svg);
    const buf = await toPptx(d, realPng, layout.numbering);
    const s = slides(buf);
    const picSlide = s.names.map((n) => xml(s, n)).find((x) => x.includes("<p:pic>"))!;
    const pic = picSlide.slice(picSlide.indexOf("<p:pic>"));
    const ext = pic.match(/<a:ext cx="(\d+)" cy="(\d+)"/)!;
    const off = pic.match(/<a:off x="(\d+)" y="(\d+)"/)!;
    const cx = Number(ext[1]);
    const cy = Number(ext[2]);
    const ratio = realPng.readUInt32BE(16) / realPng.readUInt32BE(20);
    expect(Math.abs(cx / cy / ratio - 1)).toBeLessThan(0.01);
    expect(Number(off[1])).toBeGreaterThanOrEqual(0);
    expect(Number(off[2])).toBeGreaterThanOrEqual(0);
    expect(Number(off[1]) + cx).toBeLessThanOrEqual(12192000);
    expect(Number(off[2]) + cy).toBeLessThanOrEqual(6858000);
    if (process.env.WRITE_SAMPLES === "1") {
      const full = base({
        title: "Orders platform",
        securityNotes: ["Private endpoints for data stores", "Managed identities, no secrets in config"],
        costNotes: ["Estimated 1.2k per month in the primary region"],
        risks: ["Single region deployment"],
        assumptions: ["Peak load under 200 requests per second"],
        openQuestions: ["Is a secondary region required?"],
        nodes: d.nodes.map((n, i) => ({ ...n, note: i % 2 ? undefined : `Responsible for ${n.label}` })),
      });
      const out = join(here, "..", "..", "..", "..", "..", ".superpowers", "sdd", "2026-12-09-solution-architecture-plugin");
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "task-8-sample.pptx"), await toPptx(full, realPng, layout.numbering));
    }
  });
});
