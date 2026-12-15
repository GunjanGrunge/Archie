// Regression tests for defects found by looking at real renders of the Azure landing zone fixture.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { toPng } from "../src/export/png.js";
import { renderSvg } from "../src/svg.js";
import { groupLabelWidth, layoutDiagram, type Box, type Layout } from "../src/layout.js";
import { textWidth } from "../src/text.js";
import type { IconCatalog } from "../src/icons/catalog.js";
import { DiagramSchema, type Diagram } from "../src/schema.js";
import { closeParallels, outOfBounds, randomFlat, randomGrouped, randomNested, sidewaysEnds, worstEndpoint } from "./helpers/random-diagrams.js";

const emptyCatalog: IconCatalog = { resolve: () => undefined, has: () => false, svg: () => "", list: () => [] };

const landingZone = DiagramSchema.parse(
  JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/azure-landing-zone.json", import.meta.url)), "utf8")),
);

function diagram(over: Partial<Diagram> = {}): Diagram {
  return {
    schemaVersion: 1,
    title: "T",
    summary: "",
    requirements: [],
    useCases: [],
    nodes: [
      { id: "a", label: "A", icon: "x" },
      { id: "b", label: "B", icon: "x" },
    ],
    groups: [],
    edges: [{ id: "e", from: "a", to: "b" }],
    assumptions: [],
    risks: [],
    openQuestions: [],
    securityNotes: [],
    costNotes: [],
    ...over,
  };
}

async function pixels(svg: string, width: number) {
  const png = PNG.sync.read(await toPng(svg, { width }));
  return (x: number, y: number) => {
    const i = (y * png.width + x) * 4;
    return png.data[i + 3] > 0 && png.data[i] < 160; // opaque and dark
  };
}

type P = { x: number; y: number };
const inset = (b: Box, d: number): Box => ({ x: b.x + d, y: b.y + d, w: b.w - 2 * d, h: b.h - 2 * d });
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function segmentBox(a: P, b: P): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) || 0.01, h: Math.abs(a.y - b.y) || 0.01 };
}
/** Edge label boxes read back from the SVG (text width from the font tables). */
function labelBoxes(svg: string): { id: string; box: Box }[] {
  const boxes: { id: string; box: Box }[] = [];
  for (const m of svg.matchAll(/<g data-edge-label="([^"]+)">[\s\S]*?<\/g>/g)) {
    const spans = [...m[0].matchAll(/<tspan x="([^"]*)" y="([^"]*)">([^<]*)<\/tspan>/g)];
    if (!spans.length) continue;
    const w = Math.max(...spans.map((s) => textWidth(s[3], 12)));
    const cx = Number(spans[0][1]);
    const top = Number(spans[0][2]) - 11;
    boxes.push({ id: m[1], box: { x: cx - w / 2, y: top, w, h: spans.length * 14 } });
  }
  return boxes;
}

const segments = (l: Layout) =>
  Object.entries(l.edges).flatMap(([id, pts]) => pts.slice(1).map((b, i) => ({ id, a: pts[i], b, k: i, last: i === pts.length - 2 })));

describe("text measurement", () => {
  it("does not underestimate wide capitals (W, M are about 0.9 em in the embedded font)", () => {
    expect(textWidth("W", 12)).toBeGreaterThanOrEqual(0.9 * 12);
    expect(textWidth("M", 12)).toBeGreaterThanOrEqual(0.9 * 12);
    expect(textWidth("WM", 12, true)).toBeGreaterThan(textWidth("WM", 12));
  });

  it("sizes a group so that its whole semibold title fits, even in capitals", async () => {
    const title = "WWW MMM NETWORK OPERATIONS CENTRE";
    const d = diagram({ groups: [{ id: "g", label: title, provider: "azure", kind: "x", children: ["a"] }] });
    const l = await layoutDiagram(d);
    expect(l.groups.g.w).toBeGreaterThanOrEqual(groupLabelWidth(title) + 20);
    expect(renderSvg(d, l, emptyCatalog).svg).toContain(`>${title}</text>`);
  });
});

describe("node boxes", () => {
  it("end just below the node label, so edges into the bottom of a node do not stop in empty space", async () => {
    const d = diagram({
      nodes: [
        { id: "a", label: "Internet", icon: "x" },
        { id: "b", label: "A label long enough to need three lines here", icon: "x" },
      ],
    });
    const l = await layoutDiagram(d);
    expect(l.nodes.a.h).toBeLessThan(l.nodes.b.h);
    const { svg } = renderSvg(d, l, emptyCatalog);
    for (const id of ["a", "b"]) {
      const g = svg.match(new RegExp(`<g data-node="${id}">[\\s\\S]*?</g>`))![0];
      const baselines = [...g.matchAll(/<tspan x="[^"]*" y="([^"]*)"/g)].map((m) => Number(m[1])); // layout coordinates (inside the title-offset group)
      const bottom = l.nodes[id].y + l.nodes[id].h;
      expect(bottom - Math.max(...baselines)).toBeGreaterThanOrEqual(4); // descenders stay inside
      expect(bottom - Math.max(...baselines)).toBeLessThanOrEqual(10);
    }
  });
});

describe("arrowheads", () => {
  it("point along the last segment in the rasterised image, not always to the right", async () => {
    // resvg ignores orient="auto-start-reverse" and drew every arrow pointing right.
    const { svg } = renderSvg(diagram(), await layoutDiagram(diagram()), emptyCatalog);
    const defs = svg.match(/<defs>[\s\S]*?<\/defs>/)![0];
    const test =
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">${defs}` +
      `<path d="M150 50 L50 50" stroke="#64748b" stroke-width="1.5" fill="none" marker-end="url(#ca-arrow)"/>` +
      `<path d="M150 100 L150 160" stroke="#64748b" stroke-width="1.5" fill="none" marker-end="url(#ca-arrow)"/></svg>`;
    const dark = await pixels(test, 200);
    // Leftward edge ending at x=50: the arrow's wide base lies to the right of the tip, off the line's axis.
    expect(dark(58, 46)).toBe(true);
    expect(dark(42, 46)).toBe(false);
    // Downward edge ending at y=160: the base lies above the tip.
    expect(dark(146, 152)).toBe(true);
    expect(dark(146, 168)).toBe(false);
  });
});

describe("short labelled edges", () => {
  it("get a gap between their nodes wide enough for the label and the arrowhead", async () => {
    const d = diagram({
      edges: [{ id: "e", from: "a", to: "b", label: "Corporate LAN link" }],
      groups: [{ id: "g", label: "G", provider: "onprem", kind: "x", children: ["a", "b"] }],
    });
    const l = await layoutDiagram(d);
    const gap = l.nodes.b.x - (l.nodes.a.x + l.nodes.a.w);
    expect(gap).toBeGreaterThanOrEqual(textWidth("Corporate LAN link", 12) + 28);
  });
});

describe("Azure landing zone layout", () => {
  let l: Layout;
  let svg: string;
  beforeAll(async () => {
    l = await layoutDiagram(landingZone);
    svg = renderSvg(landingZone, l, emptyCatalog).svg;
  });

  it("is compact: groups are not stretched by edges that cross them, and the shape suits a 16:9 slide", () => {
    // Before: one global layered layout made a 2400 x 2678 portrait picture with large empty areas.
    const ratio = l.width / (l.height + 130);
    expect(ratio).toBeGreaterThan(1.5);
    expect(ratio).toBeLessThan(2.6);
    const nodeArea = Object.values(l.nodes).reduce((s, b) => s + b.w * b.h, 0);
    expect(nodeArea / (l.width * l.height)).toBeGreaterThan(0.09);
  });

  it("lines up the icons of a row even when their labels wrap to different line counts, and numbers them left to right", () => {
    // Variable label heights made ELK centre the boxes, so icons in one row sat at different heights and the
    // walkthrough numbers ran 40, 42, 41 from left to right.
    const row = ["corp-lb", "corp-aks", "corp-sql"].map((id) => l.nodes[id]);
    expect(new Set(row.map((b) => b.y)).size).toBe(1);
    expect(row[0].x < row[1].x && row[1].x < row[2].x).toBe(true);
    const nums = ["corp-lb", "corp-aks", "corp-sql"].map((id) => l.numbering[id]);
    expect(nums[0] < nums[1] && nums[1] < nums[2]).toBe(true);
  });

  it("keeps children inside their groups and siblings apart", () => {
    for (const g of landingZone.groups) {
      const outer = l.groups[g.id];
      for (const c of g.children) {
        const b = l.nodes[c] ?? l.groups[c];
        expect(b.x >= outer.x && b.y >= outer.y && b.x + b.w <= outer.x + outer.w && b.y + b.h <= outer.y + outer.h, `${c} in ${g.id}`).toBe(true);
      }
      for (let i = 0; i < g.children.length; i++)
        for (let j = i + 1; j < g.children.length; j++) {
          const A = l.nodes[g.children[i]] ?? l.groups[g.children[i]];
          const B = l.nodes[g.children[j]] ?? l.groups[g.children[j]];
          expect(overlap(A, B), `${g.children[i]} vs ${g.children[j]}`).toBe(false);
        }
    }
  });

  it("routes every edge orthogonally around other nodes, group titles and group borders", () => {
    const edgeById = new Map(landingZone.edges.map((e) => [e.id, e]));
    const titles = landingZone.groups.map((g) => ({ ...l.groups[g.id], w: groupLabelWidth(g.label) + 10, h: 24 }));
    for (const s of segments(l)) {
      const e = edgeById.get(s.id)!;
      expect(s.a.x === s.b.x || s.a.y === s.b.y, `${s.id} orthogonal`).toBe(true);
      for (const [id, b] of Object.entries(l.nodes)) {
        if (id === e.from || id === e.to) continue;
        expect(overlap(segmentBox(s.a, s.b), inset(b, 2)), `${s.id} through ${id}`).toBe(false);
      }
      for (const t of titles) expect(overlap(segmentBox(s.a, s.b), t), `${s.id} through a group title`).toBe(false);
      for (const g of Object.values(l.groups)) {
        const along =
          s.a.y === s.b.y
            ? Math.max(s.a.x, s.b.x) > g.x && Math.min(s.a.x, s.b.x) < g.x + g.w && (Math.abs(s.a.y - g.y) < 3 || Math.abs(s.a.y - g.y - g.h) < 3)
            : Math.max(s.a.y, s.b.y) > g.y && Math.min(s.a.y, s.b.y) < g.y + g.h && (Math.abs(s.a.x - g.x) < 3 || Math.abs(s.a.x - g.x - g.w) < 3);
        expect(along, `${s.id} runs along a group border`).toBe(false);
      }
    }
  });

  it("keeps parallel lines of different edges at least 10 px apart", () => {
    // Before: "Default route" and "Secrets" ran 6 px apart for 314 px and read as one line.
    expect(closeParallels(l, 10)).toEqual([]);
  });

  it("starts and ends every edge on its node's border, perpendicular to the side", () => {
    expect(worstEndpoint(landingZone, l).dist).toBeLessThanOrEqual(2);
    expect(sidewaysEnds(landingZone, l)).toEqual([]);
  });

  it("keeps lines that run along a group border a full lane away from it", () => {
    // "DNS forwarding" (e-onprem-dns) ran 5 px above two subnet borders for about 370 px.
    const pts = l.edges["e-onprem-dns"];
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1],
        b = pts[k];
      const h = a.y === b.y;
      const c = h ? a.y : a.x;
      const [lo, hi] = h ? [Math.min(a.x, b.x), Math.max(a.x, b.x)] : [Math.min(a.y, b.y), Math.max(a.y, b.y)];
      for (const g of Object.values(l.groups)) {
        const [g1, g2, glo, ghi] = h ? [g.y, g.y + g.h, g.x, g.x + g.w] : [g.x, g.x + g.w, g.y, g.y + g.h];
        if (Math.min(hi, ghi) - Math.max(lo, glo) <= 40) continue;
        for (const gc of [g1, g2]) if (Math.abs(c - gc) < 12) expect(Math.abs(c - gc)).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it("keeps edge labels off other edges and off group borders", () => {
    const segs = segments(l);
    const borders = Object.values(l.groups).flatMap((g) => [
      { a: { x: g.x, y: g.y }, b: { x: g.x + g.w, y: g.y } },
      { a: { x: g.x, y: g.y + g.h }, b: { x: g.x + g.w, y: g.y + g.h } },
      { a: { x: g.x, y: g.y }, b: { x: g.x, y: g.y + g.h } },
      { a: { x: g.x + g.w, y: g.y }, b: { x: g.x + g.w, y: g.y + g.h } },
    ]);
    let crossed = 0,
      onBorder = 0;
    for (const { id, box } of labelBoxes(svg)) {
      if (segs.some((sg) => sg.id !== id && overlap(segmentBox(sg.a, sg.b), box))) crossed++;
      if (borders.some((sg) => overlap(segmentBox(sg.a, sg.b), box))) onBorder++;
    }
    expect(crossed).toBeLessThanOrEqual(1);
    expect(onBorder).toBe(0);
  });

  it("places edge labels clear of nodes, of each other and of the arrowheads", () => {
    const boxes = labelBoxes(svg);
    expect(boxes.length).toBe(landingZone.edges.filter((e) => e.label).length);
    for (const { id, box } of boxes) {
      for (const [nid, b] of Object.entries(l.nodes)) expect(overlap(box, inset(b, 6)), `label of ${id} on node ${nid}`).toBe(false);
      for (const o of boxes) if (o.id !== id) expect(overlap(box, o.box), `labels of ${id} and ${o.id}`).toBe(false);
      const pts = l.edges[id];
      const end = pts[pts.length - 1];
      const clear = Math.max(box.x - end.x, end.x - (box.x + box.w), box.y - end.y, end.y - (box.y + box.h));
      expect(clear, `label of ${id} on its arrowhead`).toBeGreaterThanOrEqual(10);
    }
  });
});

describe("seeded random nested diagrams (30)", () => {
  it("keep edge ends on node borders and different edges' parallel lines apart", async () => {
    const counts: number[] = [];
    for (let seed = 1; seed <= 30; seed++) {
      const d = randomNested(seed);
      const l = await layoutDiagram(d);
      const w = worstEndpoint(d, l);
      expect(w.dist, `seed ${seed} ${w.edge}`).toBeLessThanOrEqual(2);
      expect(outOfBounds(l), `seed ${seed}`).toEqual({ count: 0, worst: 0 });
      expect(sidewaysEnds(d, l), `seed ${seed}`).toEqual([]);
      expectLabelsInside(d, l);
      // never on top of each other (edges that share a node may share a trunk) ...
      const touching = closeParallels(l, 4, d);
      expect(touching, `seed ${seed}`).toEqual([]);
      // ... and at most one pair per diagram closer than 10 px
      const close = closeParallels(l, 10);
      counts.push(close.length);
      expect(close.length, `seed ${seed}: ${close.join(", ")}`).toBeLessThanOrEqual(1);
    }
    // Recorded in the Task 9 report: total over the 30 diagrams.
    expect(counts.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2);
  }, 60000);
});

describe("dense seeded diagrams", () => {
  // Dense random diagrams (the reviewer's generator): more long edges than the corridors between groups hold
  // at 10 px, so some pairs end up 4-9 px apart (parked); never closer, never outside the canvas.
  for (const [name, d] of [
    ["60 nodes / 80 edges (seed 3)", randomGrouped(3, 20, 80, 3)], // had route points up to 23 px outside
    ["120 nodes / 100 edges (seed 7)", randomGrouped(6, 20, 100, 7)], // had a route at y = -3
    ["120 nodes / 100 edges (flat, seed 3)", randomFlat(6, 20, 100, 3)],
    ["120 nodes / 100 edges (seed 3)", randomGrouped(6, 20, 100, 3)],
    ["40 nodes / 60 edges (seed 3)", randomGrouped(2, 20, 60, 3)], // e46 left its node sideways
  ] as const)
    it(`${name}: inside the canvas, 4 px floor, edge ends on nodes`, async () => {
      const l = await layoutDiagram(d);
      expect(worstEndpoint(d, l).dist).toBeLessThanOrEqual(2);
      expect(outOfBounds(l)).toEqual({ count: 0, worst: 0 });
      expect(closeParallels(l, 4, d)).toEqual([]);
      expect(sidewaysEnds(d, l)).toEqual([]);
      expectLabelsInside(d, l);
    }, 30000);
});

/** Every edge label box lies inside the drawing area of the layout. */
function expectLabelsInside(d: Diagram, l: Layout) {
  const { svg } = renderSvg(d, l, emptyCatalog);
  for (const { id, box } of labelBoxes(svg)) {
    expect(box.x >= 0 && box.y >= 0 && box.x + box.w <= l.width && box.y + box.h <= l.height, `label of ${id}`).toBe(true);
  }
}
