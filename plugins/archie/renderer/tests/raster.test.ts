import { describe, it, expect, vi } from "vitest";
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

  it("renders a real diagram that is not blank (sample written when WRITE_SAMPLES=1)", async () => {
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
    const out = join(here, "..", "..", "..", "..", "..", ".superpowers", "sdd", "2026-12-09-solution-architecture-plugin");
    if (process.env.WRITE_SAMPLES === "1") {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "task-6-sample.png"), png);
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

  it("rejects absurd widths with RangeError before rendering", async () => {
    await expect(toPng(SIMPLE, { width: 100000 })).rejects.toThrow(RangeError);
    // within MAX_WIDTH but over the megapixel cap for a tall SVG
    const tall = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="100" viewBox="0 0 10 100"/>';
    await expect(toPng(tall, { width: 16000 })).rejects.toThrow(/megapixel/);
  });

  it("frees every WASM object it allocates, on success and on failure", async () => {
    const { rasterStats } = await import("../src/export/raster.js");
    const before = { ...rasterStats };
    for (let i = 0; i < 40; i++) await toPng(SIMPLE, { width: 800 });
    await toJpeg(SIMPLE, { width: 800 });
    const tall = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="100" viewBox="0 0 10 100"/>';
    await expect(toPng(tall, { width: 16000 })).rejects.toThrow(RangeError);
    const allocated = rasterStats.allocated - before.allocated;
    expect(allocated).toBeGreaterThanOrEqual(81);
    expect(rasterStats.freed - before.freed + (rasterStats.freeFailed - before.freeFailed)).toBe(allocated);
  });

  it("a failing free() never hides the original render error", async () => {
    const { rasterStats, rasterHooks } = await import("../src/export/raster.js");
    const realFree = rasterHooks.free;
    rasterHooks.free = () => {
      throw new Error("recursive use of an object detected which would lead to unsafe aliasing in rust");
    };
    const before = { ...rasterStats };
    try {
      const tall = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="100" viewBox="0 0 10 100"/>';
      await expect(toPng(tall, { width: 16000 })).rejects.toThrow(/megapixel/);
      // a successful render is not turned into a failure by a failing free either
      await expect(toPng(SIMPLE, { width: 100 })).resolves.toBeDefined();
    } finally {
      rasterHooks.free = realFree;
    }
    expect(rasterStats.freed - before.freed).toBe(0);
    expect(rasterStats.freeFailed - before.freeFailed).toBe(rasterStats.allocated - before.allocated);
  });

  it("handles concurrent first use (cold module init)", async () => {
    vi.resetModules();
    const p = await import("../src/export/png.js");
    const j = await import("../src/export/jpeg.js");
    const [a, b] = await Promise.all([p.toPng(SIMPLE, { width: 200 }), j.toJpeg(SIMPLE, { width: 200 })]);
    expect(a[0]).toBe(0x89);
    expect(b[0]).toBe(0xff);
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

  it("rejects out-of-range or non-integer quality with RangeError", async () => {
    for (const quality of [0, 101, 50.5]) {
      await expect(toJpeg(SIMPLE, { quality })).rejects.toThrow(RangeError);
    }
  });

  it("honours quality (lower quality gives a smaller file)", async () => {
    const svg = await nestedSvg();
    const hi = await toJpeg(svg, { width: 1200, quality: 95 });
    const lo = await toJpeg(svg, { width: 1200, quality: 20 });
    expect(lo.length).toBeLessThan(hi.length);
  });
});
