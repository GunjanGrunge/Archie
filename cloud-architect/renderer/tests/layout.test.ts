import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layoutDiagram, type Box } from "../src/layout.js";
import type { Diagram } from "../src/schema.js";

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
