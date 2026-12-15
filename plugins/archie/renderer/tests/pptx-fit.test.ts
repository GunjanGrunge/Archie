import { describe, it, expect } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { XMLParser } from "fast-xml-parser";
import { PNG } from "pngjs";
import { toPptx } from "../src/export/pptx.js";
import type { Diagram } from "../src/schema.js";

const EMU = 914400;
const SLIDE_W = 13.33;
const SLIDE_H = 7.5;

function makePng(w = 1600, h = 900): Buffer {
  const p = new PNG({ width: w, height: h });
  p.data.fill(255);
  return PNG.sync.write(p);
}

function base(over: Partial<Diagram> = {}): Diagram {
  return {
    schemaVersion: 1,
    title: "Orders platform",
    summary: "A small web tier.",
    requirements: [],
    useCases: [],
    nodes: [{ id: "a", label: "Web", icon: "x", note: "Serves traffic" }],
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

// ---- independent, conservative fit estimate (deliberately not shared with the implementation) ----
const w = (s: string) => [...s].reduce((n, c) => n + (c.codePointAt(0)! >= 0x2e80 ? 2 : c.codePointAt(0)! >= 0x300 && c.codePointAt(0)! <= 0x36f ? 0 : 1), 0);

function wrapCount(text: string, units: number): number {
  let lines = 1;
  let cur = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const ww = w(word);
    if (ww > units) {
      // unbroken: occupies ceil(ww/units) lines on its own
      lines += cur > 0 ? 1 : 0;
      lines += Math.ceil(ww / units) - 1;
      cur = ww % units || units;
      continue;
    }
    if (cur === 0) cur = ww;
    else if (cur + 1 + ww <= units) cur += 1 + ww;
    else {
      lines++;
      cur = ww;
    }
  }
  return lines;
}

interface TextBox {
  x: number;
  y: number;
  w: number;
  h: number;
  fitsHeight: boolean;
  needed: number;
  text: string;
  isNumber: boolean;
}

function textBoxes(slideXml: string): TextBox[] {
  const out: TextBox[] = [];
  for (const sp of slideXml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? []) {
    if (!sp.includes("<p:txBody>")) continue;
    const off = sp.match(/<a:off x="(-?\d+)" y="(-?\d+)"\/>/)!;
    const ext = sp.match(/<a:ext cx="(\d+)" cy="(\d+)"\/>/)!;
    const box = { x: +off[1] / EMU, y: +off[2] / EMU, w: +ext[1] / EMU, h: +ext[2] / EMU };
    let needed = 0;
    let text = "";
    for (const p of sp.match(/<a:p>[\s\S]*?<\/a:p>/g) ?? []) {
      const runs = [...p.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]);
      const str = runs.join("").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');
      text += str + "\n";
      const sz = +(p.match(/sz="(\d+)"/)?.[1] ?? 1800) / 100;
      const indent = /<a:buChar|<a:buAutoNum/.test(p) ? 0.25 : 0;
      const units = Math.max(1, Math.floor(((box.w - indent) * 72) / (0.55 * sz)));
      const lines = str ? wrapCount(str, units) : 1;
      const bef = +(p.match(/<a:spcBef><a:spcPts val="(\d+)"/)?.[1] ?? 0) / 100;
      const aft = +(p.match(/<a:spcAft><a:spcPts val="(\d+)"/)?.[1] ?? 0) / 100;
      needed += lines * sz * 1.2 + bef + aft;
    }
    out.push({ ...box, needed, text, fitsHeight: needed <= box.h * 72, isNumber: /type="slidenum"/.test(sp) });
  }
  return out;
}

function load(buf: Buffer): string[] {
  const files = unzipSync(new Uint8Array(buf));
  return Object.keys(files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => parseInt(a.match(/(\d+)\.xml/)![1]) - parseInt(b.match(/(\d+)\.xml/)![1]))
    .map((n) => strFromU8(files[n]));
}

function assertGeometry(slides: string[]): void {
  slides.forEach((xml, i) => {
    for (const b of textBoxes(xml)) {
      const where = `slide ${i + 1} box "${b.text.slice(0, 40)}"`;
      expect(b.x, where).toBeGreaterThanOrEqual(0);
      expect(b.y, where).toBeGreaterThanOrEqual(0);
      expect(b.x + b.w, where).toBeLessThanOrEqual(SLIDE_W + 0.001);
      expect(b.y + b.h, where).toBeLessThanOrEqual(SLIDE_H + 0.001);
      if (!b.isNumber) {
        // slide-number zone: bottom right, x >= SLIDE_W - 1.2 and y >= SLIDE_H - 0.5
        const overlaps = b.x + b.w > SLIDE_W - 1.2 && b.y + b.h > SLIDE_H - 0.5;
        expect(overlaps, `${where} overlaps the slide number`).toBe(false);
      }
      expect(b.fitsHeight, `${where}: needs ${b.needed.toFixed(0)}pt of ${(b.h * 72).toFixed(0)}pt`).toBe(true);
    }
  });
}

// U+200B (zero-width space) is what hard splits of unbroken tokens insert, so it is not content
const norm = (s: string) => s.replace(/[\s\u200b]+/g, "");
const allText = (slides: string[]) => slides.flatMap((x) => textBoxes(x).filter((b) => !b.isNumber).map((b) => b.text)).join("\n");
const bodyText = (slides: string[]) => slides.flatMap((x) => textBoxes(x).filter((b) => !b.isNumber && b.y >= 1.4).map((b) => b.text)).join("\n");
const png = makePng();

describe("toPptx text fit", () => {
  it("a single 2000-char requirement is split across slides, fully preserved, and fits", async () => {
    const long = Array.from({ length: 500 }, (_, i) => `w${i}x`).join(" ").slice(0, 2000);
    const slides = load(await toPptx(base({ requirements: [long] }), png, { a: 1 }));
    assertGeometry(slides);
    const req = slides.filter((x) => /Requirements and use cases/.test(x));
    expect(req.length).toBeGreaterThanOrEqual(2);
    expect(allText(req)).toContain("(cont.)");
    expect(norm(bodyText(req).split("\n").filter((l) => l !== "Requirements").join(""))).toContain(norm(long));
  });

  it("an unbroken 2000-char token is hard-split and preserved", async () => {
    const long = "x".repeat(2000);
    const slides = load(await toPptx(base({ requirements: [long] }), png, { a: 1 }));
    assertGeometry(slides);
    expect(norm(allText(slides)).split("x").length - 1).toBe(2000);
  });

  it("hard-splitting a long URL inserts zero-width spaces, never spaces", async () => {
    const url = "https://example.com/" + "segment-0123456789/".repeat(80) + "end";
    const slides = load(await toPptx(base({ requirements: ["See " + url] }), png, { a: 1 }));
    assertGeometry(slides);
    const body = bodyText(slides.filter((x) => /Requirements and use cases/.test(x)))
      .split("\n")
      .filter((l) => l !== "Requirements")
      .join("");
    expect(body).toContain("\u200b");
    // removing the zero-width spaces restores the URL exactly: no space was added inside it
    expect(body.replace(/\u200b/g, "")).toContain(url);
    expect(body.replace(/\u200b/g, "").replace(/\s+/g, " ")).toContain("See " + url);
  });

  it("a single 3000-char walkthrough note is split, fully preserved, and fits", async () => {
    const note = Array.from({ length: 600 }, (_, i) => `n${i}`).join(" ").slice(0, 3000);
    const slides = load(await toPptx(base({ nodes: [{ id: "a", label: "Web", icon: "x", note }] }), png, { a: 1 }));
    assertGeometry(slides);
    const walk = slides.filter((x) => /Component walkthrough/.test(x));
    expect(walk.length).toBeGreaterThanOrEqual(2);
    expect(norm(bodyText(walk))).toContain(norm(note));
    expect(allText(walk)).toContain("1. Web");
  });

  it("7 CJK bullets of ~100 characters fit", async () => {
    const requirements = Array.from({ length: 7 }, (_, i) => `需求${i}` + "数据".repeat(48));
    const slides = load(await toPptx(base({ requirements }), png, { a: 1 }));
    assertGeometry(slides);
    expect(slides.filter((x) => /需求\d/.test(x)).length).toBeGreaterThanOrEqual(2);
    expect(norm(allText(slides))).toContain(norm(requirements[6]));
  });

  it("8 notes of 400 chars fit across slides", async () => {
    const nodes = Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, label: `Svc${i}`, icon: "x", note: ("note " + i + " ").repeat(80).trim() }));
    const numbering = Object.fromEntries(nodes.map((n, i) => [n.id, i + 1]));
    const slides = load(await toPptx(base({ nodes }), png, numbering));
    assertGeometry(slides);
    expect(slides.filter((x) => /Svc\d/.test(x)).length).toBeGreaterThanOrEqual(3);
  });

  it("7 risks of ~95 chars fit in the cost/risks column", async () => {
    const risks = Array.from({ length: 7 }, (_, i) => `Risk ${i} ` + "lorem ipsum ".repeat(7).slice(0, 85));
    const slides = load(await toPptx(base({ risks, costNotes: ["Short cost"] }), png, { a: 1 }));
    assertGeometry(slides);
    for (const r of risks) expect(norm(allText(slides))).toContain(norm(r));
  });

  it("emits a column heading only where that column has items on the page", async () => {
    const risks = Array.from({ length: 12 }, (_, i) => `Risk ${i} ` + "lorem ipsum ".repeat(8));
    const slides = load(await toPptx(base({ risks, costNotes: ["Only one cost"] }), png, { a: 1 }));
    assertGeometry(slides);
    const cr = slides.filter((x) => /Cost and risks/.test(x));
    expect(cr.length).toBeGreaterThanOrEqual(2);
    expect(allText([cr[0]])).toContain("Cost");
    expect(allText(cr.slice(1)).split("\n")).not.toContain("Cost");
    expect(allText(cr.slice(1)).split("\n")).toContain("Risks");
  });

  it("works when one of the cost/risks lists is empty", async () => {
    const slides = load(await toPptx(base({ costNotes: ["Only costs here"] }), png, { a: 1 }));
    assertGeometry(slides);
    const t = allText(slides).split("\n");
    expect(t).toContain("Cost");
    expect(t).not.toContain("Risks");
  });

  it("a 2000-char summary moves to its own Summary slides, preserved, and fits", async () => {
    const summary = Array.from({ length: 600 }, (_, i) => `s${i}`).join(" ").slice(0, 2000);
    const slides = load(await toPptx(base({ summary }), png, { a: 1 }));
    assertGeometry(slides);
    const text = allText(slides);
    expect(text).toContain("Summary");
    expect(norm(bodyText(slides))).toContain(norm(summary));
  });

  it("a single requirement far beyond the page cap is cut with an ellipsis, in at most 2 slides", async () => {
    const long = Array.from({ length: 2000 }, (_, i) => `w${i}`).join(" ");
    const slides = load(await toPptx(base({ requirements: [long] }), png, { a: 1 }));
    assertGeometry(slides);
    expect(slides.filter((x) => /Requirements and use cases/.test(x)).length).toBeLessThanOrEqual(2);
    expect(allText(slides)).toContain("…");
  });

  it("a short summary stays on the title slide", async () => {
    const slides = load(await toPptx(base(), png, { a: 1 }));
    expect(allText(slides)).not.toContain("Summary");
  });

  it("a 200-char title is shrunk and clamped without growing past the box", async () => {
    const title = Array.from({ length: 40 }, (_, i) => `Word${i}`).join(" ").slice(0, 200);
    const slides = load(await toPptx(base({ title }), png, { a: 1 }));
    assertGeometry(slides);
    expect(allText([slides[0]])).toContain("…");
    const sz = Number(slides[0].match(/sz="(\d+)"/)![1]) / 100;
    expect(sz).toBeGreaterThanOrEqual(28);
  });

  it("numbering with gaps and a missing node yields unique numbers (missing gets max+1)", async () => {
    const nodes = ["a", "b", "c", "d"].map((id) => ({ id, label: `N${id}`, icon: "x" }));
    const slides = load(await toPptx(base({ nodes }), png, { a: 5, b: 9, c: 2 }));
    const lines = allText(slides).split("\n").filter((l) => /^\d+\. N/.test(l));
    expect(lines).toEqual(["2. Nc", "5. Na", "9. Nb", "10. Nd"]);
  });

  it("two missing nodes get max+1 and max+2 in node order", async () => {
    const nodes = ["a", "b", "c"].map((id) => ({ id, label: `N${id}`, icon: "x" }));
    const slides = load(await toPptx(base({ nodes }), png, { b: 3 }));
    expect(allText(slides).split("\n").filter((l) => /^\d+\. N/.test(l))).toEqual(["3. Nb", "4. Na", "5. Nc"]);
  });

  it("rejects a PNG with zero width or height", async () => {
    const bad = Buffer.from(makePng(16, 9));
    bad.writeUInt32BE(0, 16);
    await expect(toPptx(base(), bad, { a: 1 })).rejects.toThrow(/invalid dimensions/);
    const bad2 = Buffer.from(makePng(16, 9));
    bad2.writeUInt32BE(0, 20);
    await expect(toPptx(base(), bad2, { a: 1 })).rejects.toThrow(/invalid dimensions/);
    await expect(toPptx(base(), Buffer.from("nope"), { a: 1 })).rejects.toThrow(/not a PNG/);
  });

  it("slides stay well-formed under the heaviest case", async () => {
    const slides = load(await toPptx(base({ requirements: ["x".repeat(3000)], summary: "y ".repeat(1500) }), png, { a: 1 }));
    const parser = new XMLParser();
    for (const s of slides) expect(() => parser.parse(s)).not.toThrow();
  });
});
