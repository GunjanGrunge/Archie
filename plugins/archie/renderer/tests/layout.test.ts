import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { layoutDiagram, type Box } from "../src/layout.js";
import { routeStats, routeTestHooks } from "../src/route.js";
import type { Diagram } from "../src/schema.js";
import { closeParallels, outOfBounds, randomFlat, randomGrouped, randomNested, reviewerNested, sidewaysEnds, worstEndpoint } from "./helpers/random-diagrams.js";

const nested = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/nested.json", import.meta.url)), "utf8"),
) as Diagram;

const EPS = 0.5;
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - EPS &&
  inner.y >= outer.y - EPS &&
  inner.x + inner.w <= outer.x + outer.w + EPS &&
  inner.y + inner.h <= outer.y + outer.h + EPS;
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS;

const nearBox = (p: { x: number; y: number }, b: Box, tol = 2) =>
  p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol &&
  (Math.abs(p.x - b.x) <= tol || Math.abs(p.x - (b.x + b.w)) <= tol ||
    Math.abs(p.y - b.y) <= tol || Math.abs(p.y - (b.y + b.h)) <= tol);

function expectFinite(l: Awaited<ReturnType<typeof layoutDiagram>>) {
  const nums: number[] = [l.width, l.height];
  for (const b of [...Object.values(l.nodes), ...Object.values(l.groups)]) nums.push(b.x, b.y, b.w, b.h);
  for (const pts of Object.values(l.edges)) for (const p of pts) nums.push(p.x, p.y);
  for (const n of nums) expect(Number.isFinite(n)).toBe(true);
}

function boxOf(l: Awaited<ReturnType<typeof layoutDiagram>>, id: string): Box {
  return l.nodes[id] ?? l.groups[id];
}

describe("layoutDiagram", () => {
  it("places every child inside its parent group", async () => {
    const l = await layoutDiagram(nested);
    for (const g of nested.groups) {
      for (const c of g.children) {
        expect(inside(boxOf(l, c), l.groups[g.id]), `${c} in ${g.id}`).toBe(true);
      }
    }
    for (const b of [...Object.values(l.nodes), ...Object.values(l.groups)]) {
      expect(inside(b, { x: 0, y: 0, w: l.width, h: l.height })).toBe(true);
    }
  });

  it("does not overlap siblings", async () => {
    const l = await layoutDiagram(nested);
    const childIds = new Set(nested.groups.flatMap((g) => g.children));
    const roots = [...nested.nodes.map((n) => n.id), ...nested.groups.map((g) => g.id)].filter(
      (id) => !childIds.has(id),
    );
    const sets = [roots, ...nested.groups.map((g) => g.children)];
    for (const ids of sets) {
      for (let i = 0; i < ids.length; i++)
        for (let j = i + 1; j < ids.length; j++)
          expect(overlap(boxOf(l, ids[i]), boxOf(l, ids[j])), `${ids[i]} vs ${ids[j]}`).toBe(false);
    }
  });

  it("gives every edge at least 2 absolute points", async () => {
    const l = await layoutDiagram(nested);
    for (const e of nested.edges) {
      expect(l.edges[e.id].length).toBeGreaterThanOrEqual(2);
      for (const p of l.edges[e.id]) {
        expect(p.x).toBeGreaterThanOrEqual(-EPS);
        expect(p.y).toBeGreaterThanOrEqual(-EPS);
        expect(p.x).toBeLessThanOrEqual(l.width + EPS);
        expect(p.y).toBeLessThanOrEqual(l.height + EPS);
      }
    }
  });

  it("anchors cross-hierarchy edges to their endpoint node borders", async () => {
    const l = await layoutDiagram(nested);
    for (const e of nested.edges) {
      const pts = l.edges[e.id];
      expect(nearBox(pts[0], l.nodes[e.from]), `${e.id} start`).toBe(true);
      expect(nearBox(pts[pts.length - 1], l.nodes[e.to]), `${e.id} end`).toBe(true);
    }
  });

  it("throws on group cycles and duplicate ids", async () => {
    const cyc: Diagram = {
      ...nested,
      groups: [
        { id: "a", label: "A", provider: "aws", kind: "vpc", children: ["b"] },
        { id: "b", label: "B", provider: "aws", kind: "vpc", children: ["a"] },
      ],
    };
    await expect(layoutDiagram(cyc)).rejects.toThrow(/^invalid diagram:.*"a"/);
    const dup: Diagram = {
      ...nested,
      groups: [{ id: "web", label: "W", provider: "aws", kind: "vpc", children: [] }],
    };
    await expect(layoutDiagram(dup)).rejects.toThrow(/^invalid diagram:.*"web"/);
  });

  it("numbers nodes uniquely 1..N in reading order", async () => {
    const l = await layoutDiagram(nested);
    const vals = Object.values(l.numbering).sort((a, b) => a - b);
    expect(Object.keys(l.numbering).sort()).toEqual(nested.nodes.map((n) => n.id).sort());
    expect(vals).toEqual(nested.nodes.map((_, i) => i + 1));
    const order = Object.keys(l.numbering).sort((a, b) => l.numbering[a] - l.numbering[b]);
    for (let i = 1; i < order.length; i++) {
      const p = l.nodes[order[i - 1]];
      const c = l.nodes[order[i]];
      expect(p.y < c.y || (p.y === c.y && p.x <= c.x)).toBe(true);
    }
  });

  it("gives an empty group a non-zero box", async () => {
    const d: Diagram = {
      ...nested,
      nodes: [],
      edges: [],
      groups: [{ id: "empty", label: "Empty", provider: "aws", kind: "vpc", children: [] }],
    };
    const l = await layoutDiagram(d);
    expect(l.groups.empty.w).toBeGreaterThan(0);
    expect(l.groups.empty.h).toBeGreaterThan(0);
  });

  it("skips edges with missing endpoints", async () => {
    const d: Diagram = { ...nested, edges: [{ id: "bad", from: "nope", to: "web" }] };
    const l = await layoutDiagram(d);
    expect(l.edges.bad).toBeUndefined();
  });

  it("is deterministic", async () => {
    const a = await layoutDiagram(nested);
    const b = await layoutDiagram(nested);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it("lays out 120 nodes in under 10s with no NaN", async () => {
    const nodes: Diagram["nodes"] = [];
    const groups: Diagram["groups"] = [];
    for (let g = 0; g < 6; g++) {
      const ids: string[] = [];
      for (let i = 0; i < 20; i++) {
        const id = `n${g}_${i}`;
        nodes.push({ id, label: id, icon: "generic.server" });
        ids.push(id);
      }
      groups.push({ id: `g${g}`, label: `G${g}`, provider: "aws", kind: "vpc", children: ids });
    }
    const edges: Diagram["edges"] = [];
    for (let k = 0; k < 100; k++) {
      const a = nodes[(k * 7) % 120].id;
      const b = nodes[(k * 13 + 5) % 120].id;
      if (a !== b) edges.push({ id: `e${k}`, from: a, to: b });
    }
    const d: Diagram = { ...nested, nodes, groups, edges };
    const t0 = Date.now();
    const l = await layoutDiagram(d);
    expect(Date.now() - t0).toBeLessThan(10000);
    expectFinite(l);
    for (const e of edges) {
      const pts = l.edges[e.id];
      expect(nearBox(pts[0], l.nodes[e.from]), `${e.id} start`).toBe(true);
      expect(nearBox(pts[pts.length - 1], l.nodes[e.to]), `${e.id} end`).toBe(true);
    }
    expect(Object.keys(l.nodes)).toHaveLength(120);
  }, 20000);
});

describe("edge endpoints", () => {
  // Fixtures with whole-pixel coordinates hid endpoints coming loose: fractional ELK positions plus nudging
  // moved first/last points up to 14 px off their node. Every check is "within 2 px of the node's border".
  const expectAnchored = (d: Diagram, l: Awaited<ReturnType<typeof layoutDiagram>>, what: string) => {
    const w = worstEndpoint(d, l);
    expect(w.dist, `${what}: ${w.edge}`).toBeLessThanOrEqual(2);
  };
  const wholePixels = (l: Awaited<ReturnType<typeof layoutDiagram>>) => {
    for (const b of [...Object.values(l.nodes), ...Object.values(l.groups)])
      for (const v of [b.x, b.y, b.w, b.h]) expect(Number.isInteger(v)).toBe(true);
  };

  it("lie on the node border in nested.json", async () => {
    const l = await layoutDiagram(nested);
    expectAnchored(nested, l, "nested");
    wholePixels(l);
  });

  it("lie on the node border when siblings have mixed heights (fractional layout positions)", async () => {
    const d: Diagram = {
      ...nested,
      nodes: [
        { id: "a", label: "Short", icon: "x" },
        { id: "b", label: "A much longer label that wraps over three lines", icon: "x" },
        { id: "c", label: "C", icon: "x" },
        { id: "d", label: "Another long label that also wraps around", icon: "x" },
        { id: "e", label: "E", icon: "x" },
      ],
      groups: [
        { id: "g1", label: "One", provider: "azure", kind: "x", children: ["a"] },
        { id: "g2", label: "Two", provider: "azure", kind: "x", children: ["b", "c", "d"] },
      ],
      edges: [
        { id: "e1", from: "a", to: "b", label: "x" },
        { id: "e2", from: "a", to: "c" },
        { id: "e3", from: "a", to: "d" },
        { id: "e4", from: "e", to: "a" },
        { id: "e5", from: "e", to: "d", label: "long label here" },
        { id: "e6", from: "c", to: "e" },
      ],
    };
    const l = await layoutDiagram(d);
    expectAnchored(d, l, "mixed");
    wholePixels(l);
  });

  it("lie on the node border in 30 seeded random nested diagrams", async () => {
    for (let seed = 1; seed <= 30; seed++) {
      const d = randomNested(seed);
      const l = await layoutDiagram(d);
      expectAnchored(d, l, `seed ${seed}`);
    }
  }, 60000);

  it("lie on the node border in 120- and 200-node diagrams", async () => {
    for (const d of [randomFlat(6, 20, 100, 3), randomFlat(10, 20, 120, 7)]) {
      const l = await layoutDiagram(d);
      expectAnchored(d, l, `${d.nodes.length} nodes`);
    }
  }, 60000);
});

// The 200- and 300-node runs take about 25 s together: run them with STRESS=1 (npm test stays fast).
const STRESS = Boolean(process.env.STRESS);

describe("routing at scale", () => {
  // Wall-clock bounds are generous (slow CI). The checks that matter: the 4 px floor between edges that share
  // no node, every point inside the canvas, edge ends on their nodes and perpendicular to their sides, and
  // consistent grid bookkeeping.
  const expectSound = (d: Diagram, l: Awaited<ReturnType<typeof layoutDiagram>>) => {
    expect(worstEndpoint(d, l).dist).toBeLessThanOrEqual(2);
    expect(sidewaysEnds(d, l)).toEqual([]);
    expect(outOfBounds(l)).toEqual({ count: 0, worst: 0 });
    expect(closeParallels(l, 4, d)).toEqual([]);
    expect(routeStats.floorViolations).toBe(0);
    expect(routeStats.usageConsistent).toBe(true);
  };

  it("120 nodes / 100 edges (seed 7): sound, with bounded search work", async () => {
    const d = randomGrouped(6, 20, 100, 7); // had a route 3 px above the canvas
    const t0 = Date.now();
    const l = await layoutDiagram(d);
    expect(Date.now() - t0).toBeLessThan(6000);
    expectSound(d, l);
    // each edge is searched a few times at most (first route, faster retry, bounded reroutes)
    expect(routeStats.searches).toBeLessThanOrEqual(3 * d.edges.length + 3 * 60);
    expect(routeStats.reroutes).toBeLessThanOrEqual(60 + 2 * 60);
  }, 30000);

  it("60 nodes / 80 edges (seed 3): sound, no floor violation left (e47 ended 8 px before e29 on its line)", async () => {
    const d = randomGrouped(3, 20, 80, 3);
    const l = await layoutDiagram(d);
    expectSound(d, l);
  }, 30000);

  it("40 nodes / 60 edges (seed 3): sound (e46 used to leave its node sideways)", async () => {
    const d = randomGrouped(2, 20, 60, 3);
    const l = await layoutDiagram(d);
    expectSound(d, l);
  }, 30000);

  it.skipIf(!STRESS)("200 nodes / 250 edges (seed 3): sound, including e112/e210 that ran on one line", async () => {
    const d = randomGrouped(10, 20, 250, 3);
    const t0 = Date.now();
    const l = await layoutDiagram(d);
    expect(Date.now() - t0).toBeLessThan(25000);
    expectSound(d, l);
  }, 60000);

  it.skipIf(!STRESS)("300 nodes / 400 edges (seed 3): sound", async () => {
    const d = randomGrouped(15, 20, 400, 3);
    const t0 = Date.now();
    const l = await layoutDiagram(d);
    expect(Date.now() - t0).toBeLessThan(60000);
    expectSound(d, l);
  }, 120000);

  it("keeps the old route and its grid occupancy when a reroute fails", async () => {
    // usageConsistent recounts occupancy from the grid routes in place, so it fails if a failed reroute does
    // not take the old route's occupancy back.
    routeTestHooks.failReroutes = true;
    try {
      const d = randomGrouped(3, 20, 80, 3); // dense: many conflicts, so many reroutes are attempted
      const l = await layoutDiagram(d);
      expect(routeStats.failedReroutes).toBeGreaterThan(0);
      expect(routeStats.usageConsistent).toBe(true);
      expect(worstEndpoint(d, l).dist).toBeLessThanOrEqual(2);
      expect(outOfBounds(l).count).toBe(0);
    } finally {
      routeTestHooks.failReroutes = false;
    }
  }, 30000);
});

describe("reviewer's nested diagrams (60 seeds)", () => {
  it("leave and enter every node perpendicular to its side, inside the canvas, with the 4 px floor", async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const d = reviewerNested(seed); // seeds 3 (e36) and 60 (e26) ran along their target's border
      const l = await layoutDiagram(d);
      expect(sidewaysEnds(d, l), `seed ${seed}`).toEqual([]);
      expect(outOfBounds(l).count, `seed ${seed}`).toBe(0);
      expect(closeParallels(l, 4, d), `seed ${seed}`).toEqual([]);
      expect(worstEndpoint(d, l).dist, `seed ${seed}`).toBeLessThanOrEqual(2);
    }
  }, 60000);
});

describe("determinism", () => {
  it("gives the same layout in two separate processes", () => {
    const require = createRequire(import.meta.url);
    const viteNode = require.resolve("vite-node/vite-node.mjs");
    const script = fileURLToPath(new URL("./helpers/layout-hash.ts", import.meta.url));
    const run = () => {
      const r = spawnSync(process.execPath, [viteNode, script], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return JSON.parse(r.stdout.trim().split("\n").pop()!);
    };
    const a = run();
    const b = run();
    expect(b).toEqual(a);
    expect(a.fixture).toMatch(/^[0-9a-f]{16}$/);
  }, 60000);
});
