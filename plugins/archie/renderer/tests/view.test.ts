import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { filterDiagramByView } from "../src/view.js";
import type { Diagram } from "../src/schema.js";
import { main, slugify } from "../src/cli.js";
import { toPng } from "../src/export/png.js";
import { toJpeg } from "../src/export/jpeg.js";
import { defaultWidth, MAX_WIDTH, nativeSvgSize } from "../src/export/raster.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

const node = (id: string) => ({ id, label: id, icon: "generic.server" });
const group = (id: string, children: string[]) => ({ id, label: id, provider: "generic" as const, kind: "zone", children });

function sample(): Diagram {
  return {
    schemaVersion: 1,
    title: "Contoso",
    summary: "s",
    requirements: ["r"],
    useCases: ["u"],
    nodes: [node("net-fw"), node("net-lb"), node("sec-kv"), node("app-api"), node("app-db"), node("other")],
    groups: [
      group("root", ["zone-a", "zone-b", "zone-empty"]),
      group("zone-a", ["net-fw", "sec-kv", "inner"]),
      group("inner", ["app-api", "net-lb"]),
      group("zone-b", ["app-db"]),
      group("zone-empty", ["other"]),
    ],
    edges: [
      { id: "e1", from: "net-fw", to: "net-lb", label: "x" },
      { id: "e2", from: "net-lb", to: "app-api", label: "y" },
      { id: "e3", from: "app-api", to: "app-db", label: "z" },
      { id: "e4", from: "sec-kv", to: "net-fw", label: "w" },
    ],
    assumptions: ["a"],
    risks: ["r"],
    openQuestions: ["q"],
    securityNotes: ["s"],
    costNotes: ["c"],
  };
}

describe("filterDiagramByView", () => {
  it("keeps the prefixed nodes, all ancestor groups, and edges whose both ends are kept", () => {
    const v = filterDiagramByView(sample(), ["net"]);
    expect(v.nodes.map((n) => n.id)).toEqual(["net-fw", "net-lb"]);
    expect(v.groups.map((g) => g.id)).toEqual(["root", "zone-a", "inner"]); // ancestors all the way up
    expect(v.edges.map((e) => e.id)).toEqual(["e1"]); // e2 and e4 lose an endpoint
  });

  it("drops groups with no kept descendant and trims children to kept ids", () => {
    const v = filterDiagramByView(sample(), ["net"]);
    expect(v.groups.find((g) => g.id === "zone-b")).toBeUndefined();
    expect(v.groups.find((g) => g.id === "zone-empty")).toBeUndefined();
    expect(v.groups.find((g) => g.id === "root")!.children).toEqual(["zone-a"]);
    expect(v.groups.find((g) => g.id === "zone-a")!.children).toEqual(["net-fw", "inner"]);
    expect(v.groups.find((g) => g.id === "inner")!.children).toEqual(["net-lb"]);
  });

  it("several views are a union; ids are untouched", () => {
    const d = sample();
    const v = filterDiagramByView(d, ["net", "sec"]);
    expect(v.nodes.map((n) => n.id)).toEqual(["net-fw", "net-lb", "sec-kv"]);
    expect(v.edges.map((e) => e.id)).toEqual(["e1", "e4"]);
    for (const n of v.nodes) expect(d.nodes.some((o) => o.id === n.id && o.label === n.label)).toBe(true);
  });

  it("suffixes the title and keeps every other field", () => {
    const d = sample();
    expect(filterDiagramByView(d, ["net"]).title).toBe("Contoso (Network view)");
    expect(filterDiagramByView(d, ["sec"]).title).toBe("Contoso (Security view)");
    expect(filterDiagramByView(d, ["app"]).title).toBe("Contoso (Application view)");
    expect(filterDiagramByView(d, ["net", "sec"]).title).toBe("Contoso (Network + Security views)");
    const v = filterDiagramByView(d, ["app"]);
    expect({ ...v, title: "", nodes: [], groups: [], edges: [] }).toEqual({ ...d, title: "", nodes: [], groups: [], edges: [] });
  });

  it("does not modify the input", () => {
    const d = sample();
    const before = JSON.stringify(d);
    filterDiagramByView(d, ["net"]);
    filterDiagramByView(d, ["net", "sec", "app"]);
    expect(JSON.stringify(d)).toBe(before);
  });

  it("returns no nodes when no id carries the prefix", () => {
    const d = sample();
    d.nodes = d.nodes.filter((n) => !n.id.startsWith("sec-"));
    expect(filterDiagramByView(d, ["sec"]).nodes).toEqual([]);
    expect(filterDiagramByView(d, ["sec"]).groups).toEqual([]);
  });

  it("a prefixed group without kept nodes is dropped; a group with kept nodes below is kept whatever its id", () => {
    const d = sample();
    d.groups.push(group("net-empty-subnet", ["other"]));
    const v = filterDiagramByView(d, ["net"]);
    expect(v.groups.some((g) => g.id === "net-empty-subnet")).toBe(false);
    expect(v.groups.some((g) => g.id === "zone-a")).toBe(true);
  });
});

describe("render --view", () => {
  let dir: string;
  let cache: string;
  let file: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "ca view "));
    cache = join(dir, "cache");
    writeStubIconCache(cache, []);
    file = join(dir, "diagram.json");
    writeFileSync(file, JSON.stringify(sample()));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => vi.restoreAllMocks());

  async function run(...extra: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
    vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void err.push(a.join(" ")));
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(a.join(" ")));
    const outDir = join(dir, `out-${Math.random().toString(36).slice(2)}`);
    const code = await main(["render", file, "--out", outDir, "--cache-dir", cache, ...extra]);
    return { code, out: out.join("\n"), err: err.join("\n"), outDir };
  }

  it("writes <stem>-<view>.<ext> with the view's title and only its components", async () => {
    const r = await run("--formats", "html,png", "--view", "net");
    expect(r.code, r.err).toBe(0);
    expect(readdirSync(r.outDir).sort()).toEqual(["contoso-net.html", "contoso-net.png"]);
    const html = readFileSync(join(r.outDir, "contoso-net.html"), "utf8");
    expect(html).toContain("<title>Contoso (Network view)</title>");
    expect(html).toContain("net-fw");
    expect(html).not.toContain("app-api");
    expect(html).toContain("<li>a</li>"); // assumptions unchanged
  });

  it("accepts comma-separated and repeated --view, and `all` (the whole diagram, plain file names)", async () => {
    const a = await run("--formats", "html", "--view", "net,sec");
    expect(readdirSync(a.outDir)).toEqual(["contoso-net-sec.html"]);
    const b = await run("--formats", "html", "--view", "sec", "--view", "net");
    expect(readdirSync(b.outDir)).toEqual(["contoso-net-sec.html"]);
    const c = await run("--formats", "html", "--view=all");
    expect(readdirSync(c.outDir)).toEqual(["contoso.html"]);
    expect(readFileSync(join(c.outDir, "contoso.html"), "utf8")).toContain("app-api");
  });

  it("exits 1 with a one-line message when no node carries the prefix, and writes nothing", async () => {
    const empty = join(dir, "noview.json");
    const d = sample();
    d.nodes = d.nodes.filter((n) => !n.id.startsWith("sec-"));
    d.groups = d.groups.map((g) => ({ ...g, children: g.children.filter((c) => c !== "sec-kv") }));
    d.edges = d.edges.filter((e) => e.from !== "sec-kv" && e.to !== "sec-kv");
    writeFileSync(empty, JSON.stringify(d));
    file = empty;
    const r = await run("--formats", "html", "--view", "sec");
    file = join(dir, "diagram.json");
    expect(r.code).toBe(1);
    expect(r.err).toContain("no nodes with prefix sec- in this diagram (ids not prefixed by the specialists?)");
    expect(existsSync(r.outDir)).toBe(false);
  });

  it("exits 2 for an unknown view", async () => {
    const r = await run("--formats", "html", "--view", "ops");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown view "ops"/);
  });
});

describe("raster width follows the native SVG width", () => {
  const svgOf = (w: number, h: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#08c"/></svg>`;
  const pngWidth = (b: Buffer) => b.readUInt32BE(16);

  it("reads the native size from width/height or the viewBox", () => {
    expect(nativeSvgSize(svgOf(2776, 1500))).toEqual({ width: 2776, height: 1500 });
    expect(nativeSvgSize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 300"></svg>')).toEqual({ width: 900, height: 300 });
    expect(nativeSvgSize("not svg")).toBeUndefined();
  });

  it("small SVGs still give at least 2400 px", async () => {
    expect(pngWidth(await toPng(svgOf(800, 400)))).toBe(2400);
    expect(pngWidth(await toPng(svgOf(1200, 600)))).toBe(2400);
  });

  it("a wide native SVG is rasterised at twice its width (PNG and JPEG)", async () => {
    expect(pngWidth(await toPng(svgOf(2776, 1500)))).toBe(5552);
    const jpg = await toJpeg(svgOf(3000, 800));
    // JPEG: find the SOF0 marker for the width
    let w = 0;
    for (let i = 2; i < jpg.length - 9; i++) {
      if (jpg[i] === 0xff && (jpg[i + 1] === 0xc0 || jpg[i + 1] === 0xc2)) {
        w = jpg.readUInt16BE(i + 7);
        break;
      }
    }
    expect(w).toBe(6000);
  });

  it("caps at MAX_WIDTH and at the megapixel limit, never below 2400", () => {
    expect(defaultWidth(svgOf(12000, 3000))).toBe(MAX_WIDTH);
    // 5000 x 5000: twice the width would be 10000 x 10000 = 100 MP, within the cap
    expect(defaultWidth(svgOf(5000, 5000))).toBe(10000);
    // 7000 x 7000: 14000 x 14000 = 196 MP is over the cap, so the width is reduced to the cap
    const w = defaultWidth(svgOf(7000, 7000));
    expect(w).toBeLessThan(14000);
    expect(w * w).toBeLessThanOrEqual(100_000_000);
    // an extremely tall picture keeps 2400 (and is then refused by the existing cap, as before)
    expect(defaultWidth(svgOf(1000, 60000))).toBe(2400);
  });

  it("an explicit width still wins", async () => {
    expect(pngWidth(await toPng(svgOf(2776, 1500), { width: 1000 }))).toBe(1000);
  });

  it("the PNG of a real render is as wide as the native SVG demands", async () => {
    const img = PNG.sync.read(await toPng(svgOf(3100, 900)));
    expect(img.width).toBe(6200);
  });
});

describe("render file stems avoid Windows reserved names", () => {
  it.each([
    ["CON", "con-diagram"],
    ["Nul", "nul-diagram"],
    ["com1", "com1-diagram"],
    ["LPT9", "lpt9-diagram"],
    ["aux.", "aux-diagram"],
    [" prn ", "prn-diagram"],
    ["console", "console"],
    ["com10", "com10"],
    ["Contoso", "contoso"],
  ])("%j -> %j", (title, stem) => expect(slugify(title)).toBe(stem));
});
