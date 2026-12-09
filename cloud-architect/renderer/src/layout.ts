import ELK from "elkjs/lib/elk.bundled.js";
import type { Diagram } from "./schema.js";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Layout {
  width: number;
  height: number;
  nodes: Record<string, Box>;
  groups: Record<string, Box>;
  edges: Record<string, { x: number; y: number }[]>;
  numbering: Record<string, number>;
}

const ICON = 96;
const LABEL_H = 28;
const NODE_W = ICON;
const NODE_H = ICON + LABEL_H;
const GROUP_PAD = 24;
const GROUP_LABEL_H = 28;
const EMPTY_GROUP_W = 160;
const EMPTY_GROUP_H = 96;

interface ElkNode {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: ElkNode[];
  edges?: ElkEdge[];
  layoutOptions?: Record<string, string>;
}
interface ElkPoint {
  x: number;
  y: number;
}
interface ElkEdge {
  id: string;
  sources: string[];
  targets: string[];
  container?: string;
  sections?: { startPoint: ElkPoint; endPoint: ElkPoint; bendPoints?: ElkPoint[] }[];
}

export async function layoutDiagram(d: Diagram): Promise<Layout> {
  const nodeIds = new Set(d.nodes.map((n) => n.id));
  const groupIds = new Set(d.groups.map((g) => g.id));

  // First group to claim a child wins.
  const parentOf = new Map<string, string>();
  for (const g of d.groups) {
    for (const c of g.children) {
      if (c === g.id || parentOf.has(c)) continue;
      if (nodeIds.has(c) || groupIds.has(c)) parentOf.set(c, g.id);
    }
  }

  const seen = new Set<string>();
  for (const id of [...d.nodes.map((n) => n.id), ...d.groups.map((g) => g.id)]) {
    if (seen.has(id)) throw new Error(`invalid diagram: duplicate id "${id}"`);
    seen.add(id);
  }
  for (const g of d.groups) {
    if (g.children.includes(g.id)) throw new Error(`invalid diagram: group cycle at "${g.id}"`);
    const visited = new Set<string>([g.id]);
    for (let p = parentOf.get(g.id); p !== undefined; p = parentOf.get(p)) {
      if (visited.has(p)) throw new Error(`invalid diagram: group cycle at "${g.id}"`);
      visited.add(p);
    }
  }

  const elkNodes = new Map<string, ElkNode>();
  for (const n of d.nodes) elkNodes.set(n.id, { id: n.id, width: NODE_W, height: NODE_H });
  for (const g of d.groups) {
    elkNodes.set(g.id, {
      id: g.id,
      children: [],
      layoutOptions: {
        "elk.padding": `[top=${GROUP_PAD + GROUP_LABEL_H},left=${GROUP_PAD},bottom=${GROUP_PAD},right=${GROUP_PAD}]`,
        "elk.nodeSize.constraints": "MINIMUM_SIZE",
        "elk.nodeSize.minimum": `(${EMPTY_GROUP_W},${EMPTY_GROUP_H})`,
      },
    });
  }

  const root: ElkNode = {
    id: "__root__",
    children: [],
    edges: [],
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.aspectRatio": "1.78",
      "elk.randomSeed": "1",
      "elk.padding": "[top=24,left=24,bottom=24,right=24]",
      "elk.spacing.nodeNode": "40",
      "elk.layered.spacing.nodeNodeBetweenLayers": "64",
      "elk.spacing.edgeNode": "24",
      "elk.layered.spacing.edgeNodeBetweenLayers": "24",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "16",
    },
  };

  // Attach in declaration order (nodes then groups) for determinism.
  for (const id of [...d.nodes.map((n) => n.id), ...d.groups.map((g) => g.id)]) {
    const el = elkNodes.get(id)!;
    const p = parentOf.get(id);
    (p ? elkNodes.get(p)!.children! : root.children!).push(el);
  }

  for (const e of d.edges) {
    if (!elkNodes.has(e.from) || !elkNodes.has(e.to)) continue;
    root.edges!.push({ id: e.id, sources: [e.from], targets: [e.to] });
  }

  const ElkCtor = ELK as unknown as new () => { layout(g: unknown): Promise<unknown> };
  const elk = new ElkCtor();
  const out = (await elk.layout(root)) as ElkNode;

  const nodes: Record<string, Box> = {};
  const groups: Record<string, Box> = {};
  const origin = new Map<string, ElkPoint>([["__root__", { x: 0, y: 0 }]]);

  const walk = (n: ElkNode, ox: number, oy: number) => {
    for (const c of n.children ?? []) {
      const x = ox + (c.x ?? 0);
      const y = oy + (c.y ?? 0);
      const box = { x, y, w: c.width ?? 0, h: c.height ?? 0 };
      if (groupIds.has(c.id)) groups[c.id] = box;
      else nodes[c.id] = box;
      origin.set(c.id, { x, y });
      walk(c, x, y);
    }
  };
  walk(out, 0, 0);

  const edges: Record<string, ElkPoint[]> = {};
  for (const e of out.edges ?? []) {
    const sec = e.sections?.[0];
    if (!sec) continue;
    const o = origin.get(e.container ?? "__root__") ?? { x: 0, y: 0 };
    const pts = [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint];
    edges[e.id] = pts.map((p) => ({ x: p.x + o.x, y: p.y + o.y }));
  }

  let width = out.width ?? 0;
  let height = out.height ?? 0;
  for (const b of [...Object.values(nodes), ...Object.values(groups)]) {
    width = Math.max(width, b.x + b.w + GROUP_PAD);
    height = Math.max(height, b.y + b.h + GROUP_PAD);
  }

  const order = Object.keys(nodes).sort((a, b) => {
    const A = nodes[a];
    const B = nodes[b];
    return A.y - B.y || A.x - B.x || a.localeCompare(b);
  });
  const numbering: Record<string, number> = {};
  order.forEach((id, i) => (numbering[id] = i + 1));

  return { width, height, nodes, groups, edges, numbering };
}
