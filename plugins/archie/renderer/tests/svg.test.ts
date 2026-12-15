import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { renderSvg } from "../src/svg.js";
import { layoutDiagram } from "../src/layout.js";
import { buildCatalog, defaultAliasesPath, type IconCatalog, type IconEntry } from "../src/icons/catalog.js";
import type { Diagram } from "../src/schema.js";

const ICON_A =
  '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 18 18">' +
  '<defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#123456"/><stop offset="1" stop-color="#abcdef"/></linearGradient>' +
  "<style>.cls-1{fill:url(#a)}</style></defs>" +
  '<path class="cls-1" d="M1 1L17 1L9 17z"/><use xlink:href="#a"/><rect fill="url(#a)" width="2" height="2"/></svg>';
const ICON_B =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<defs><radialGradient id="a"><stop offset="0" stop-color="#ff0000"/></radialGradient>' +
  "<style>.cls-1{fill:#00ff00}.cls-2{fill:url(#a)}</style></defs>" +
  '<path class="cls-1" d="M2 2H30V30H2z"/><circle class="cls-2" cx="16" cy="16" r="5"/></svg>';

function fakeCatalog(extra: Record<string, string> = {}): IconCatalog {
  const svgs: Record<string, string> = { "azure.a": ICON_A, "aws.b": ICON_B, ...extra };
  const entry = (id: string): IconEntry => ({ id, provider: id.split(".")[0] as IconEntry["provider"], label: id, file: id });
  return {
    resolve: (k) => (svgs[k] ? entry(k) : k === "alias-a" ? entry("azure.a") : undefined),
    has: (id) => id in svgs,
    svg: (id) => svgs[id],
    list: () => Object.keys(svgs).map(entry),
  };
}

function diagram(over: Partial<Diagram> = {}): Diagram {
  return {
    schemaVersion: 1,
    title: "Test & <Title>",
    summary: "",
    requirements: [],
    useCases: [],
    nodes: [
      { id: "n1", label: "Alpha", icon: "azure.a" },
      { id: "n2", label: "Beta", icon: "aws.b" },
    ],
    groups: [
      { id: "g1", label: "Outer", provider: "azure", kind: "vnet", children: ["g2"] },
      { id: "g2", label: "Inner", provider: "aws", kind: "vpc", children: ["n1", "n2"] },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", label: "calls", style: "dashed" },
    ],
    assumptions: [],
    risks: [],
    openQuestions: [],
    securityNotes: [],
    costNotes: [],
    ...over,
  };
}

async function render(d: Diagram, cat = fakeCatalog(), opts?: { showNumbers?: boolean }) {
  const l = await layoutDiagram(d);
  return { l, ...renderSvg(d, l, cat, opts) };
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });

function allIds(svg: string): string[] {
  return [...svg.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1]);
}

describe("renderSvg", () => {
  it("outputs valid XML with a viewBox covering the layout plus title and legend", async () => {
    const { svg, l } = await render(diagram());
    expect(XMLValidator.validate(svg)).toBe(true);
    const vb = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/)!;
    expect(Number(vb[1])).toBeGreaterThanOrEqual(l.width);
    expect(Number(vb[2])).toBeGreaterThan(l.height);
    expect(svg).toContain("Segoe UI, Helvetica, Arial, sans-serif");
  });

  it("contains labels, node/group data attributes and group order outer first", async () => {
    const { svg } = await render(diagram());
    expect(svg).toContain("Alpha");
    expect(svg).toContain("Beta");
    expect(svg).toContain('data-node="n1"');
    expect(svg).toContain('data-node="n2"');
    expect(svg).toContain('data-group="g1"');
    expect(svg.indexOf('data-group="g1"')).toBeLessThan(svg.indexOf('data-group="g2"'));
    expect(svg.indexOf('data-group="g2"')).toBeLessThan(svg.indexOf('data-node="n1"'));
  });

  it("keeps icon path data verbatim", async () => {
    const { svg, missingIcons } = await render(diagram());
    expect(svg).toContain('d="M1 1L17 1L9 17z"');
    expect(svg).toContain('d="M2 2H30V30H2z"');
    expect(missingIcons).toEqual([]);
  });

  it("accepts an icon given as alias", async () => {
    const d = diagram();
    d.nodes[0].icon = "alias-a";
    const { svg, missingIcons } = await render(d);
    expect(svg).toContain('d="M1 1L17 1L9 17z"');
    expect(missingIcons).toEqual([]);
  });

  it("draws a generic shape for unknown icons and reports each id once", async () => {
    const d = diagram();
    d.nodes[0].icon = "azure.nope";
    d.nodes[1].icon = "azure.nope";
    const { svg, missingIcons } = await render(d);
    expect(missingIcons).toEqual(["azure.nope"]);
    expect(svg).toContain("Alpha");
    expect(XMLValidator.validate(svg)).toBe(true);
  });

  it("namespaces embedded icon ids, classes and references so two icons never collide", async () => {
    const { svg } = await render(diagram());
    expect(XMLValidator.validate(svg)).toBe(true);
    const ids = allIds(svg);
    expect(new Set(ids).size).toBe(ids.length);
    const idSet = new Set(ids);
    const refs = [
      ...[...svg.matchAll(/url\(\s*['"]?#([^)'"\s]+)/g)].map((m) => m[1]),
      ...[...svg.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]),
    ];
    expect(refs.length).toBeGreaterThanOrEqual(4);
    for (const r of refs) expect(idSet.has(r)).toBe(true);
    // No un-prefixed leftovers from the vendor icons.
    expect(svg).not.toContain('id="a"');
    expect(svg).not.toContain('class="cls-1"');
    expect(svg).not.toMatch(/[ ,{]\.cls-1\{/);
    // Class selectors and class attributes agree.
    const classes = [...svg.matchAll(/class="([^"]+)"/g)].map((m) => m[1]);
    for (const c of classes) expect(svg).toContain(`.${c}{`);
    expect(new Set(classes).size).toBe(classes.length > 0 ? 3 : 0);
  });

  it("wraps or truncates a 200-character label inside the node width", async () => {
    const d = diagram();
    d.nodes[0].label = "W".repeat(200);
    const { svg, l } = await render(d);
    expect(XMLValidator.validate(svg)).toBe(true);
    const node = svg.match(/<g data-node="n1">([\s\S]*?)<\/g>/)![1];
    const lines = [...node.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map((m) => m[1]);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(lines[lines.length - 1].endsWith("…")).toBe(true);
    for (const ln of lines) expect(ln.length * 0.56 * 12).toBeLessThanOrEqual(l.nodes.n1.w * 1.3);
    expect(lines.join("").length).toBeLessThan(200);
  });

  it("escapes markup characters and keeps CJK and accents verbatim", async () => {
    const d = diagram();
    d.nodes[0].label = "R&D <core>";
    d.nodes[1].label = "数据库 café";
    d.groups[0].label = "A \"q\" & B";
    const { svg } = await render(d);
    expect(XMLValidator.validate(svg)).toBe(true);
    expect(svg).toContain("R&amp;D &lt;core&gt;");
    expect(svg).toContain("数据库 café");
    expect(svg).toContain("Test &amp; &lt;Title&gt;");
    const doc = parser.parse(svg);
    expect(JSON.stringify(doc)).toContain("R&D <core>");
  });

  it("draws group borders in the provider colour and nothing else uses it", async () => {
    const { svg } = await render(diagram());
    const g1 = svg.match(/<g data-group="g1">([\s\S]*?)<\/g>/)![1];
    const g2 = svg.match(/<g data-group="g2">([\s\S]*?)<\/g>/)![1];
    expect(g1).toContain('stroke="#0078D4"');
    expect(g2).toContain('stroke="#FF9900"');
  });

  it("renders edge style, arrowhead, label and legend", async () => {
    const { svg } = await render(diagram());
    expect(svg).toContain("stroke-dasharray");
    expect(svg).toContain("marker-end");
    expect(svg).toContain("calls");
    expect(svg).toContain("data-legend");
    expect(svg).toContain("Azure");
    expect(svg).toContain("AWS");
    expect(svg).not.toContain("Google Cloud");
  });

  it("shows number badges only with showNumbers", async () => {
    const off = await render(diagram());
    expect(off.svg).not.toContain("data-badge");
    const on = await render(diagram(), fakeCatalog(), { showNumbers: true });
    expect(XMLValidator.validate(on.svg)).toBe(true);
    const node = on.svg.match(/<g data-node="n1">([\s\S]*?)<\/g>/)![1];
    expect(node).toContain("data-badge");
    expect(node).toContain(`>${on.l.numbering.n1}</text>`);
  });
});

describe("renderSvg root attributes", () => {
  const one = async (svg: string) => {
    const d = diagram({ nodes: [{ id: "n1", label: "X", icon: "azure.a" }], groups: [], edges: [] });
    return render(d, fakeCatalog({ "azure.a": svg }));
  };

  it("preserves root presentation attributes and namespaces class", async () => {
    const { svg } = await one(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="none" stroke="#123" class="r"><path d="M0 0L5 5"/></svg>',
    );
    expect(XMLValidator.validate(svg)).toBe(true);
    const nested = svg.match(/<svg x=[^>]*>/)![0];
    expect(nested).toContain('fill="none"');
    expect(nested).toContain('stroke="#123"');
    expect(nested).toMatch(/class="i0-r"/);
    const ids = allIds(svg);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("rewrites url(#id) in a root style attribute", async () => {
    const { svg } = await one(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" style="fill:url(#g)"><defs><linearGradient id="g"><stop offset="0" stop-color="#000"/></linearGradient></defs><path d="M0 0H9V9z"/></svg>',
    );
    expect(XMLValidator.validate(svg)).toBe(true);
    expect(svg).toContain('style="fill:url(#i0-g)"');
    expect(allIds(svg)).toContain("i0-g");
  });

  it("falls back to width/height when the icon root has no viewBox", async () => {
    const { svg, missingIcons } = await one(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="20"><path d="M1 1h5"/></svg>',
    );
    expect(missingIcons).toEqual([]);
    expect(svg).toMatch(/<svg x="[^"]*" y="[^"]*" width="56" height="56" viewBox="0 0 24 20"/);
    expect(svg).toContain('d="M1 1h5"');
  });
});

const PACKS = fileURLToPath(
  new URL("../../../../../.superpowers/sdd/2026-12-09-solution-architecture-plugin/icon-cache", import.meta.url),
);

describe.skipIf(!existsSync(PACKS))("renderSvg with real icon packs", () => {
  it("renders real vendor icons into valid XML with unique ids and resolvable references", async () => {
    const cat = buildCatalog(PACKS, defaultAliasesPath());
    const picks = ["azure", "aws", "gcp"].flatMap((p) => cat.list(p as "azure").slice(0, 4).map((e) => e.id));
    const d = diagram({
      nodes: picks.map((id, i) => ({ id: `n${i}`, label: id, icon: id })),
      groups: [],
      edges: [],
    });
    const { svg, missingIcons } = await render(d, cat);
    expect(missingIcons).toEqual([]);
    expect(XMLValidator.validate(svg)).toBe(true);
    const ids = allIds(svg);
    expect(new Set(ids).size).toBe(ids.length);
    const idSet = new Set(ids);
    for (const m of svg.matchAll(/url\(\s*['"]?#([^)'"\s]+)/g)) expect(idSet.has(m[1])).toBe(true);
    for (const m of svg.matchAll(/href="#([^"]+)"/g)) expect(idSet.has(m[1])).toBe(true);
  });
});
