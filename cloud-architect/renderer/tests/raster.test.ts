import { describe, it, expect } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { toPng } from "../src/export/png.js";
import { toJpeg } from "../src/export/jpeg.js";
import { layoutDiagram } from "../src/layout.js";
import { renderSvg } from "../src/svg.js";
import { buildCatalog, defaultAliasesPath } from "../src/icons/catalog.js";
import { DiagramSchema } from "../src/schema.js";

const here = dirname(fileURLToPath(import.meta.url));
const SIMPLE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">' +
  '<rect x="20" y="20" width="60" height="40" fill="#ff0000"/>' +
  '<text x="100" y="60" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="20">Hello</text></svg>';
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function nestedSvg(): Promise<string> {
  const raw = JSON.parse(readFileSync(join(here, "fixtures", "nested.json"), "utf8"));
  const d = DiagramSchema.parse(raw);
  const catalog = buildCatalog(join(here, "fixtures", "packs"), defaultAliasesPath());
  return renderSvg(d, await layoutDiagram(d), catalog).svg;
}

describe("toPng", () => {
  it("emits a PNG with the signature and requested width", async () => {
    const buf = await toPng(SIMPLE, { width: 400 });
    expect([...buf.subarray(0, 8)]).toEqual(PNG_SIG);
    expect(buf.readUInt32BE(16)).toBe(400);
    expect(buf.readUInt32BE(20)).toBe(200);
  });

  it("defaults to 2400 px wide", async () => {
    const buf = await toPng(SIMPLE);
    expect(buf.readUInt32BE(16)).toBe(2400);
  });

  it("renders text (not blank) using the bundled font", async () => {
    const svg = SIMPLE.replace('<rect x="20" y="20" width="60" height="40" fill="#ff0000"/>', "");
    const img = PNG.sync.read(await toPng(svg, { width: 400 }));
    let dark = 0;
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 3] > 0 && img.data[i] < 100) dark++;
    expect(dark).toBeGreaterThan(200);
  });

  it("renders a real diagram that is not blank, and saves a sample", async () => {
    const png = await toPng(await nestedSvg(), { width: 2400 });
    const img = PNG.sync.read(png);
    const colours = new Set<number>();
    let nonWhite = 0;
    for (let i = 0; i < img.data.length; i += 4) {
      const a = img.data[i + 3];
      if (a > 0 && !(img.data[i] > 250 && img.data[i + 1] > 250 && img.data[i + 2] > 250)) nonWhite++;
      if (colours.size < 200) colours.add((img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2]);
    }
    expect(colours.size).toBeGreaterThan(20);
    expect(nonWhite / (img.width * img.height)).toBeGreaterThan(0.01);
    const out = join(here, "..", "..", "..", ".superpowers", "sdd", "2026-12-09-solution-architecture-plugin");
    try {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "task-6-sample.png"), png);
    } catch {
      /* sample output is best-effort */
    }
  });

  it("throws a clear Error for invalid SVG", async () => {
    await expect(toPng("not an svg")).rejects.toThrow(/invalid SVG/i);
  });

  it("throws RangeError for bad widths", async () => {
    await expect(toPng(SIMPLE, { width: 0 })).rejects.toThrow(RangeError);
    await expect(toPng(SIMPLE, { width: -5 })).rejects.toThrow(RangeError);
    await expect(toPng(SIMPLE, { width: 10.5 })).rejects.toThrow(RangeError);
    await expect(toJpeg(SIMPLE, { width: 0 })).rejects.toThrow(RangeError);
  });
});

describe("toJpeg", () => {
  it("starts with FF D8, has requested dimensions and a white corner (no transparency)", async () => {
    const buf = await toJpeg(SIMPLE, { width: 400 });
    expect(buf[0]).toBe(0xff);
    expect(buf[1]).toBe(0xd8);
    const img = jpeg.decode(buf, { useTArray: true });
    expect(img.width).toBe(400);
    expect(img.height).toBe(200);
    for (const [x, y] of [[0, 0], [399, 0], [0, 199], [399, 199]]) {
      const i = (y * img.width + x) * 4;
      expect(img.data[i]).toBeGreaterThan(245);
      expect(img.data[i + 1]).toBeGreaterThan(245);
      expect(img.data[i + 2]).toBeGreaterThan(245);
    }
  });

  it("honours quality (lower quality gives a smaller file)", async () => {
    const svg = await nestedSvg();
    const hi = await toJpeg(svg, { width: 1200, quality: 95 });
    const lo = await toJpeg(svg, { width: 1200, quality: 20 });
    expect(lo.length).toBeLessThan(hi.length);
  });
});
