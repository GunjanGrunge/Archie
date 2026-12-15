// Seeded random nested diagrams for layout and routing sweeps (deterministic: same seed, same diagram).
import type { Diagram } from "../../src/schema.js";
import type { Layout } from "../../src/layout.js";

type P = { x: number; y: number };
type B = { x: number; y: number; w: number; h: number };

function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

function base(over: Partial<Diagram>): Diagram {
  return {
    schemaVersion: 1,
    title: "T",
    summary: "",
    requirements: [],
    useCases: [],
    nodes: [],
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

/**
 * Three outer groups, each with 2-3 subgroups of 3-6 nodes and one loose node, plus three ungrouped nodes
 * (about 40 nodes) and 30-55 random edges, half of them labelled. Labels of random length give siblings of
 * different heights, so the layout engine produces fractional positions.
 */
export function randomNested(seed: number): Diagram {
  const rnd = rng(seed);
  const nodes: Diagram["nodes"] = [];
  const groups: Diagram["groups"] = [];
  const edges: Diagram["edges"] = [];
  for (let o = 0; o < 3; o++) {
    const kids: string[] = [];
    const ns = 2 + Math.floor(rnd() * 2);
    for (let g = 0; g < ns; g++) {
      const ids: string[] = [];
      const k = 3 + Math.floor(rnd() * 4);
      for (let i = 0; i < k; i++) {
        const id = `n${o}_${g}_${i}`;
        nodes.push({ id, label: rnd() < 0.3 ? "A rather long label that wraps onto more lines" : `Svc ${o}${g}${i}`, icon: "x" });
        ids.push(id);
      }
      groups.push({ id: `s${o}_${g}`, label: `Subnet ${o}.${g}`, provider: "azure", kind: "subnet", children: ids });
      kids.push(`s${o}_${g}`);
    }
    nodes.push({ id: `x${o}`, label: `Loose ${o}`, icon: "x" });
    kids.push(`x${o}`);
    groups.push({ id: `o${o}`, label: `Outer ${o}`, provider: (["azure", "aws", "gcp"] as const)[o], kind: "vpc", children: kids });
  }
  for (let i = 0; i < 3; i++) nodes.push({ id: `u${i}`, label: `User ${i}`, icon: "x" });
  const ne = 30 + Math.floor(rnd() * 25);
  for (let k = 0; k < ne; k++) {
    const a = nodes[Math.floor(rnd() * nodes.length)].id;
    const b = nodes[Math.floor(rnd() * nodes.length)].id;
    if (a !== b) edges.push({ id: `e${k}`, from: a, to: b, label: k % 2 ? `lbl ${k}` : undefined, style: k % 3 ? "solid" : "dashed" });
  }
  return base({ nodes, groups, edges });
}

/** Nested diagrams from the Task 9 reviewer's probe generator (same seeds, same diagrams). */
export function reviewerNested(seed: number): Diagram {
  const rnd = rng(seed);
  const nodes: Diagram["nodes"] = [];
  const groups: Diagram["groups"] = [];
  const edges: Diagram["edges"] = [];
  for (let o = 0; o < 3; o++) {
    const kids: string[] = [];
    const ns = 2 + Math.floor(rnd() * 2);
    for (let g = 0; g < ns; g++) {
      const ids: string[] = [];
      const k = 3 + Math.floor(rnd() * 4);
      for (let i = 0; i < k; i++) {
        const id = `n${o}_${g}_${i}`;
        nodes.push({ id, label: rnd() < 0.3 ? "A rather long label that wraps" : `Svc ${o}${g}${i}`, icon: "x" });
        ids.push(id);
      }
      groups.push({ id: `s${o}_${g}`, label: `Subnet ${o}.${g}`, provider: "azure", kind: "subnet", children: ids });
      kids.push(`s${o}_${g}`);
    }
    nodes.push({ id: `x${o}`, label: `Loose ${o}`, icon: "x" });
    kids.push(`x${o}`);
    groups.push({ id: `o${o}`, label: `Outer ${o}`, provider: (["azure", "aws", "gcp"] as const)[o], kind: "vpc", children: kids });
  }
  for (let i = 0; i < 3; i++) nodes.push({ id: `u${i}`, label: `User ${i}`, icon: "x" });
  const ne = 30 + Math.floor(rnd() * 25);
  for (let k = 0; k < ne; k++) {
    const a = nodes[Math.floor(rnd() * nodes.length)].id;
    const b = nodes[Math.floor(rnd() * nodes.length)].id;
    if (a !== b) edges.push({ id: `e${k}`, from: a, to: b, label: k % 2 ? `lbl ${k}` : undefined });
  }
  return base({ nodes, groups, edges });
}

/** `nGroups` flat groups of `perGroup` nodes with `nEdges` random edges. */
export function randomFlat(nGroups: number, perGroup: number, nEdges: number, seed: number): Diagram {
  const rnd = rng(seed);
  const nodes: Diagram["nodes"] = [];
  const groups: Diagram["groups"] = [];
  const edges: Diagram["edges"] = [];
  for (let g = 0; g < nGroups; g++) {
    const ids: string[] = [];
    for (let i = 0; i < perGroup; i++) {
      const id = `n${g}_${i}`;
      nodes.push({ id, label: rnd() < 0.3 ? `Node ${g}-${i} with a long wrapping name` : `Node ${g}-${i}`, icon: "x" });
      ids.push(id);
    }
    groups.push({ id: `g${g}`, label: `Group ${g}`, provider: "aws", kind: "vpc", children: ids });
  }
  for (let k = 0; k < nEdges; k++) {
    const a = nodes[Math.floor(rnd() * nodes.length)].id;
    const b = nodes[Math.floor(rnd() * nodes.length)].id;
    if (a !== b) edges.push({ id: `e${k}`, from: a, to: b, label: k % 3 === 0 ? `flow ${k}` : undefined });
  }
  return base({ nodes, groups, edges });
}

/**
 * `nGroups` flat groups of `perGroup` nodes with `nEdges` random edges, the same generator (and so the same
 * diagrams for a seed) as the Task 9 reviewer's probe scripts.
 */
export function randomGrouped(nGroups: number, perGroup: number, nEdges: number, seed: number): Diagram {
  const rnd = rng(seed);
  const nodes: Diagram["nodes"] = [];
  const groups: Diagram["groups"] = [];
  const edges: Diagram["edges"] = [];
  for (let g = 0; g < nGroups; g++) {
    const ids: string[] = [];
    for (let i = 0; i < perGroup; i++) {
      const id = `n${g}_${i}`;
      nodes.push({ id, label: `Node ${g}-${i} service`, icon: "generic.server" });
      ids.push(id);
    }
    groups.push({ id: `g${g}`, label: `Group ${g}`, provider: (["aws", "azure", "gcp", "onprem"] as const)[g % 4], kind: "vpc", children: ids });
  }
  for (let k = 0; k < nEdges; k++) {
    const a = nodes[Math.floor(rnd() * nodes.length)].id;
    const b = nodes[Math.floor(rnd() * nodes.length)].id;
    if (a !== b) edges.push({ id: `e${k}`, from: a, to: b, label: k % 3 === 0 ? `flow ${k}` : undefined, style: k % 2 ? "dashed" : "solid" });
  }
  return base({ nodes, groups, edges });
}

/** Route points outside [0, width] x [0, height], with how far out the worst one is. */
export function outOfBounds(l: Layout): { count: number; worst: number } {
  let count = 0,
    worst = 0;
  for (const pts of Object.values(l.edges))
    for (const p of pts) {
      const out = Math.max(-p.x, -p.y, p.x - l.width, p.y - l.height);
      if (out > 0) {
        count++;
        worst = Math.max(worst, out);
      }
    }
  return { count, worst };
}

/**
 * Edge ends that leave or enter their node sideways: the first (last) segment must be perpendicular to the
 * node side its endpoint lies on, never running along the node's outline. Returns "edge:start|end" entries.
 */
export function sidewaysEnds(d: Diagram, l: Layout): string[] {
  const out: string[] = [];
  const check = (p: P, q: P, b: B, tag: string) => {
    const onV = Math.abs(p.x - b.x) < 0.5 || Math.abs(p.x - b.x - b.w) < 0.5;
    const onH = Math.abs(p.y - b.y) < 0.5 || Math.abs(p.y - b.y - b.h) < 0.5;
    const horizontal = p.y === q.y;
    if ((onV && !onH && !horizontal) || (onH && !onV && horizontal)) out.push(tag);
  };
  for (const e of d.edges) {
    const pts = l.edges[e.id];
    if (!pts || e.from === e.to || !l.nodes[e.from] || !l.nodes[e.to]) continue;
    check(pts[0], pts[1], l.nodes[e.from], `${e.id}:start`);
    check(pts[pts.length - 1], pts[pts.length - 2], l.nodes[e.to], `${e.id}:end`);
  }
  return out;
}

/** Distance from p to the border of b (0 on the border). */
export function distToBorder(p: P, b: B): number {
  const inside = p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
  if (inside) return Math.min(p.x - b.x, b.x + b.w - p.x, p.y - b.y, b.y + b.h - p.y);
  return Math.hypot(Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), Math.max(b.y - p.y, 0, p.y - (b.y + b.h)));
}

/** Largest distance of any edge's first/last point from its source/target node border. */
export function worstEndpoint(d: Diagram, l: Layout): { dist: number; edge?: string } {
  let worst = { dist: 0, edge: undefined as string | undefined };
  for (const e of d.edges) {
    const pts = l.edges[e.id];
    if (!pts || !l.nodes[e.from] || !l.nodes[e.to]) continue;
    for (const dd of [distToBorder(pts[0], l.nodes[e.from]), distToBorder(pts[pts.length - 1], l.nodes[e.to])])
      if (dd > worst.dist) worst = { dist: dd, edge: e.id };
  }
  return worst;
}

/**
 * Pairs of parallel segments of different edges that run closer than `sep` to each other over more than
 * 10 px; such lines read as one line. With a diagram, pairs of edges that share a source or a target node
 * (a shared trunk) are not counted.
 */
export function closeParallels(l: Layout, sep = 10, exemptSharedNodes?: Diagram): string[] {
  const ends = new Map((exemptSharedNodes?.edges ?? []).map((e) => [e.id, e]));
  const shares = (a: string, b: string) => {
    const x = ends.get(a),
      y = ends.get(b);
    return !!x && !!y && (x.from === y.from || x.to === y.to);
  };
  const segs: { id: string; a: P; b: P }[] = [];
  for (const [id, pts] of Object.entries(l.edges)) for (let i = 1; i < pts.length; i++) segs.push({ id, a: pts[i - 1], b: pts[i] });
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i],
        t = segs[j];
      if (s.id === t.id || shares(s.id, t.id)) continue;
      if ((s.a.x === s.b.x && s.a.y === s.b.y) || (t.a.x === t.b.x && t.a.y === t.b.y)) continue;
      const sh = s.a.y === s.b.y,
        th = t.a.y === t.b.y;
      if (sh !== th) continue;
      const c1 = sh ? s.a.y : s.a.x,
        c2 = sh ? t.a.y : t.a.x;
      const [l1, h1] = sh ? [Math.min(s.a.x, s.b.x), Math.max(s.a.x, s.b.x)] : [Math.min(s.a.y, s.b.y), Math.max(s.a.y, s.b.y)];
      const [l2, h2] = sh ? [Math.min(t.a.x, t.b.x), Math.max(t.a.x, t.b.x)] : [Math.min(t.a.y, t.b.y), Math.max(t.a.y, t.b.y)];
      if (Math.abs(c1 - c2) < sep && Math.min(h1, h2) - Math.max(l1, l2) > 10) out.push(`${s.id}/${t.id} ${Math.abs(c1 - c2)}px`);
    }
  return out;
}
