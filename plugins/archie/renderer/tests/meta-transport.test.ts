import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { main } from "../src/cli.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

/** The lead escapes `<` as `&lt;` for transport; merge restores it in META text only. */
let dir: string;
let cache: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ca meta "));
  cache = join(dir, "cache");
  writeStubIconCache(cache, []);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const frag = (o: Record<string, unknown>) => ({
  nodes: [{ id: "net-a", label: "A &lt; B", icon: "generic.server", note: "Keep &lt; here" }],
  groups: [],
  edges: [],
  assumptions: ["fragment says &lt; 5"],
  risks: [],
  openQuestions: [],
  securityNotes: [],
  costNotes: [],
  ...o,
});

async function mergeWith(meta: Record<string, unknown>) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const m = join(dir, "meta.json");
  const f = join(dir, "frag.json");
  const out = join(dir, "diagram.json");
  writeFileSync(m, JSON.stringify(meta));
  writeFileSync(f, JSON.stringify(frag({})));
  const code = await main(["merge", "--out", out, "--meta", m, f, "--cache-dir", cache]);
  return { code, out, diagram: code === 0 ? JSON.parse(readFileSync(out, "utf8")) : undefined };
}

describe("merge restores the transport escape in META text", () => {
  it("decodes &lt; in title, summary, requirements, useCases and meta lists; leaves & and > alone", async () => {
    const r = await mergeWith({
      title: "Latency &lt; 200 ms & more",
      summary: "p95 &lt; 200 ms and x > y",
      requirements: ["latency &lt; 200 ms", "R&D > 3", "literal &amp;lt; stays", "&amp; stays"],
      useCases: ["when a &lt; b"],
      assumptions: ["meta assumption &lt; 3"],
      risks: ["risk &lt; x"],
    });
    expect(r.code).toBe(0);
    const d = r.diagram;
    expect(d.title).toBe("Latency < 200 ms & more");
    expect(d.summary).toBe("p95 < 200 ms and x > y");
    expect(d.requirements).toEqual(["latency < 200 ms", "R&D > 3", "literal &amp;lt; stays", "&amp; stays"]);
    expect(d.useCases).toEqual(["when a < b"]);
    expect(d.assumptions).toContain("meta assumption < 3");
    expect(d.risks).toEqual(["risk < x"]);
  });

  it("does not decode fragment strings", async () => {
    const r = await mergeWith({ title: "T", summary: "S", requirements: [], useCases: [] });
    expect(r.diagram.nodes[0].label).toBe("A &lt; B");
    expect(r.diagram.nodes[0].note).toBe("Keep &lt; here");
    expect(r.diagram.assumptions).toContain("fragment says &lt; 5");
  });

  it("renders the requirement escaped exactly once in the HTML and the PPTX slides", async () => {
    const r = await mergeWith({ title: "Latency", summary: "S", requirements: ["latency &lt; 200 ms"], useCases: [] });
    const outDir = join(dir, "render");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await main(["render", r.out, "--formats", "html,pptx", "--out", outDir, "--cache-dir", cache])).toBe(0);
    const html = readFileSync(join(outDir, "latency.html"), "utf8");
    expect(html).toContain("latency &lt; 200 ms");
    expect(html).toContain("<li>latency &lt; 200 ms</li>");
    expect(html).not.toContain("latency &amp;lt;");
    const zip = unzipSync(new Uint8Array(readFileSync(join(outDir, "latency.pptx"))));
    const slideXml = Object.entries(zip)
      .filter(([n]) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .map(([, b]) => strFromU8(b))
      .join("\n");
    expect(slideXml).toContain("latency &lt; 200 ms"); // XML-escaped once: PowerPoint shows `<`
    expect(slideXml).not.toContain("latency &amp;lt;");
  });
});
