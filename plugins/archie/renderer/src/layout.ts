import ELK from "elkjs/lib/elk.bundled.js";
import type { Diagram } from "./schema.js";
import { routeEdges } from "./route.js";
import { textWidth, wrapText } from "./text.js";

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

/** Node geometry shared with svg.ts: an icon at the top of a fixed-width box, the wrapped label below it. */
export const NODE_W = 96;
export const NODE_ICON_TOP = 8;
export const NODE_ICON = 56;
export const NODE_FONT = 13;
export const NODE_LINE_H = 15;
export const NODE_MAX_LINES = 3;
/** Distance from the bottom of the icon to the first label baseline. */
export const NODE_LABEL_OFFSET = 16;
const NODE_LABEL_BOTTOM = 6; // descenders and a little air below the last baseline

export const nodeLabelLines = (label: string) => wrapText(label, NODE_FONT, NODE_W - 8, NODE_MAX_LINES);
/** Box height of a node: tight around icon and label, so edges ending at its bottom touch the text. */
export function nodeHeight(label: string): number {
  const lines = Math.max(1, nodeLabelLines(label).length);
  return NODE_ICON_TOP + NODE_ICON + NODE_LABEL_OFFSET + (lines - 1) * NODE_LINE_H + NODE_LABEL_BOTTOM;
}
const GROUP_PAD = 20;
const GROUP_LABEL_H = 28;
const EMPTY_GROUP_W = 160;
const EMPTY_GROUP_H = 96;
const CANVAS_PAD = 24;
/** Gap between neighbouring boxes; wide enough for a few edges to run between them. */
const SPACING = 36;
/** Gap between layers of a layered container. */
const LAYER_GAP = 56;
/** Edge label font and wrap width used by svg.ts, and the clearance kept on each side of a label. */
export const EDGE_LABEL_FONT = 12;
export const EDGE_LABEL_MAX_W = 120;
const EDGE_LABEL_CLEAR = 22;
/** Default width:height of packed containers. */
const TARGET_RATIO = 16 / 9;
/** Container shapes tried for packed containers (see layoutDiagram). */
const PACK_RATIOS = [TARGET_RATIO, 1.2, 2.4, 3.2];
/**
 * The picture area of the diagram slide (inches, see export/pptx.ts) and the height the title and legend add
 * to the drawing (in layout units): used to choose the shape that is drawn largest on the slide.
 */
const SLIDE_AREA = { w: 12.33, h: 6.15, chrome: 130 };
/** y of the left/right edge ports below a node box's top: the centre of the icon drawn by svg.ts (8 + 56 / 2). */
const NODE_PORT_Y = NODE_ICON_TOP + NODE_ICON / 2;
const ROOT = "__root__";

/** Font size of group titles drawn by svg.ts (semibold). */
export const GROUP_FONT = 13;
/** Width of a group title as drawn by svg.ts. */
export const groupLabelWidth = (label: string) => textWidth(label, GROUP_FONT, true);

interface ElkNode {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: ElkNode[];
  edges?: { id: string; sources: string[]; targets: string[] }[];
  layoutOptions?: Record<string, string>;
}

interface Placed {
  w: number;
  h: number;
  /** Child positions relative to the container's top-left corner. */
  pos: Map<string, { x: number; y: number }>;
}

type ElkLayout = { layout(g: unknown): Promise<unknown> };

/**
 * Shelf packing for containers that hold several groups (management groups, VNets with subnets): children keep
 * their declared order, left to right in rows. The row width is chosen among all widths the children can make
 * so that the result is compact and close to `ratio` (width:height).
 */
export function packRows(
  sizes: { w: number; h: number }[],
  ratio = TARGET_RATIO,
  spacing = SPACING,
  spacingX = spacing,
): { w: number; h: number; pos: { x: number; y: number }[] } {
  const place = (limit: number) => {
    const pos: { x: number; y: number }[] = [];
    let x = 0,
      y = 0,
      rowH = 0,
      w = 0;
    for (const s of sizes) {
      if (x > 0 && x + s.w > limit + 0.01) {
        y += rowH + spacing;
        x = 0;
        rowH = 0;
      }
      pos.push({ x, y });
      x += s.w + spacingX;
      rowH = Math.max(rowH, s.h);
      w = Math.max(w, x - spacingX);
    }
    return { w, h: y + rowH, pos };
  };
  const limits = new Set<number>([Math.max(0, ...sizes.map((s) => s.w))]);
  for (let i = 0; i < sizes.length; i++) {
    let sum = -spacingX;
    for (let j = i; j < sizes.length; j++) limits.add((sum += sizes[j].w + spacingX));
  }
  let best: ReturnType<typeof place> | undefined;
  let bestScore = Infinity;
  for (const limit of [...limits].sort((a, b) => a - b)) {
    const r = place(limit);
    if (r.w === 0 || r.h === 0) return r;
    const score = r.w * r.h * (1 + Math.abs(Math.log(r.w / r.h / ratio)));
    if (score < bestScore - 0.01) {
      best = r;
      bestScore = score;
    }
  }
  return best ?? place(0);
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

  // Direct children of every container, in declaration order (nodes then groups).
  const childrenOf = new Map<string, string[]>([[ROOT, []], ...d.groups.map((g) => [g.id, []] as [string, string[]])]);
  for (const id of [...d.nodes.map((n) => n.id), ...d.groups.map((g) => g.id)]) childrenOf.get(parentOf.get(id) ?? ROOT)!.push(id);

  // Placement edges: an edge between a and b links the two children of their lowest common container that
  // hold a and b, so related boxes are laid out next to each other in flow order.
  const chain = (id: string) => {
    const out = [id];
    for (let p = parentOf.get(id); p !== undefined; p = parentOf.get(p)) out.push(p);
    out.push(ROOT);
    return out.reverse();
  };
  const placement = new Map<string, [string, string][]>();
  const placementKeys = new Set<string>();
  // Widest label of an edge drawn directly between two children of a container: the gap between layers
  // must hold it with room for the arrowhead.
  const labelGap = new Map<string, number>();
  // Widest label of an edge between nodes that sit directly in two sibling groups (firewall in one subnet,
  // gateway in the next): the gap between those groups must hold the label clear of both borders.
  const rowGap = new Map<string, number>();
  for (const e of d.edges) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to) || e.from === e.to) continue;
    const a = chain(e.from);
    const b = chain(e.to);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (e.label && a[i] === e.from && b[i] === e.to) {
      const w = Math.min(textWidth(e.label, EDGE_LABEL_FONT), EDGE_LABEL_MAX_W) + 2 * EDGE_LABEL_CLEAR;
      labelGap.set(a[i - 1], Math.max(labelGap.get(a[i - 1]) ?? 0, w));
      // In a packed container the two nodes sit in one row: the gap between them holds the label too.
      rowGap.set(a[i - 1], Math.max(rowGap.get(a[i - 1]) ?? 0, Math.min(textWidth(e.label, EDGE_LABEL_FONT), EDGE_LABEL_MAX_W) + 16));
    }
    if (e.label && a[i] !== e.from && b[i] !== e.to && a[i + 1] === e.from && b[i + 1] === e.to) {
      const w = Math.min(textWidth(e.label, EDGE_LABEL_FONT), EDGE_LABEL_MAX_W) + 16;
      rowGap.set(a[i - 1], Math.max(rowGap.get(a[i - 1]) ?? 0, w));
      // In a layered container the layers (the two sibling groups) must be as far apart.
      labelGap.set(a[i - 1], Math.max(labelGap.get(a[i - 1]) ?? 0, w));
    }
    if (e.label && a[i] !== undefined && b[i] !== undefined && (a[i] === e.from) !== (b[i] === e.to)) {
      // A node and a group (a load balancer in a subnet, an application directly in the VPC): the gap between
      // the two boxes must hold the label (the line also crosses the group's padding).
      const w = Math.min(textWidth(e.label, EDGE_LABEL_FONT), EDGE_LABEL_MAX_W) + 16 - GROUP_PAD;
      rowGap.set(a[i - 1], Math.max(rowGap.get(a[i - 1]) ?? 0, w));
      labelGap.set(a[i - 1], Math.max(labelGap.get(a[i - 1]) ?? 0, w));
    }
    const key = `${a[i]}\u0000${b[i]}`;
    if (placementKeys.has(key)) continue;
    placementKeys.add(key);
    placement.set(a[i - 1], [...(placement.get(a[i - 1]) ?? []), [a[i], b[i]]]);
  }

  const ElkCtor = ELK as unknown as new () => ElkLayout;
  const elk = new ElkCtor();
  const label = new Map(d.groups.map((g) => [g.id, g.label]));
  let placed = new Map<string, Placed>();
  const elkMemo = new Map<string, Promise<ElkNode>>();
  const nodeH = new Map(d.nodes.map((n) => [n.id, nodeHeight(n.label)]));
  // Every node takes the space of a three-line label while boxes are placed, so the icons of a row line up
  // (ELK centres boxes of different heights); the final box is then cut to the node's own label.
  const NODE_SLOT_H = NODE_ICON_TOP + NODE_ICON + NODE_LABEL_OFFSET + (NODE_MAX_LINES - 1) * NODE_LINE_H + NODE_LABEL_BOTTOM;
  const sizeOf = (id: string) => (groupIds.has(id) ? placed.get(id)! : { w: NODE_W, h: NODE_SLOT_H });

  // Bottom-up: every container is laid out once its child groups have their final size.
  const ratioOf = new Map<string, number>();
  const isPacked = (id: string) => id !== ROOT && childrenOf.get(id)!.filter((k) => groupIds.has(k)).length >= 2;
  const layoutContainer = async (id: string): Promise<void> => {
    const kids = childrenOf.get(id)!;
    for (const k of kids) if (groupIds.has(k)) await layoutContainer(k);
    const isRoot = id === ROOT;
    const pad = isRoot
      ? { top: CANVAS_PAD, left: CANVAS_PAD, bottom: CANVAS_PAD, right: CANVAS_PAD }
      : { top: GROUP_PAD + GROUP_LABEL_H, left: GROUP_PAD, bottom: GROUP_PAD, right: GROUP_PAD };
    const pos = new Map<string, { x: number; y: number }>();
    let w = 0,
      h = 0;
    if (kids.length === 0) {
      // empty group: only its minimum size
    } else if (isPacked(id)) {
      const r = packRows(kids.map(sizeOf), ratioOf.get(id) ?? TARGET_RATIO, SPACING, Math.max(SPACING, Math.ceil(rowGap.get(id) ?? 0)));
      kids.forEach((k, i) => pos.set(k, r.pos[i]));
      w = r.w;
      h = r.h;
    } else {
      const graph: ElkNode = {
        id,
        children: kids.map((k) => ({ id: k, width: sizeOf(k).w, height: sizeOf(k).h })),
        edges: (placement.get(id) ?? []).map(([s, t], i) => ({ id: `p${i}`, sources: [s], targets: [t] })),
        layoutOptions: {
          "elk.algorithm": "layered",
          "elk.direction": "RIGHT",
          "elk.aspectRatio": String(TARGET_RATIO),
          "elk.randomSeed": "1",
          "elk.padding": "[top=0,left=0,bottom=0,right=0]",
          "elk.spacing.nodeNode": String(SPACING),
          "elk.spacing.componentComponent": String(SPACING),
          "elk.layered.spacing.nodeNodeBetweenLayers": String(Math.max(LAYER_GAP, Math.ceil(labelGap.get(id) ?? 0))),
          "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
        },
      };
      // The same container with the same child sizes always gives the same result: run ELK once for it.
      const key = JSON.stringify([id, graph.children!.map((c) => [c.width, c.height])]);
      if (!elkMemo.has(key)) elkMemo.set(key, elk.layout(graph) as Promise<ElkNode>);
      const out = await elkMemo.get(key)!;
      for (const c of out.children ?? []) {
        // Whole pixels: every box, port and grid line is then exact, so edge ends sit on node borders.
        const s = sizeOf(c.id);
        const x = Math.round(c.x ?? 0),
          y = Math.round(c.y ?? 0);
        pos.set(c.id, { x, y });
        w = Math.max(w, x + s.w);
        h = Math.max(h, y + s.h);
      }
    }
    for (const p of pos.values()) {
      p.x += pad.left;
      p.y += pad.top;
    }
    w += pad.left + pad.right;
    h += pad.top + pad.bottom;
    if (!isRoot) {
      w = Math.max(w, EMPTY_GROUP_W, Math.ceil(groupLabelWidth(label.get(id)!)) + 2 * GROUP_PAD);
      h = Math.max(h, EMPTY_GROUP_H);
    }
    placed.set(id, { w, h, pos });
  };
  // Packed containers can be made wider or taller. Each one in turn (largest first, twice round) tries a few
  // shapes; the combination kept is the one drawn largest when the picture is fitted into the diagram area of
  // a 16:9 slide.
  const evaluate = async () => {
    placed = new Map();
    await layoutContainer(ROOT);
    const { w, h } = placed.get(ROOT)!;
    return { scale: Math.min(SLIDE_AREA.w / w, SLIDE_AREA.h / (h + SLIDE_AREA.chrome)), placed };
  };
  let best = await evaluate();
  const packed = d.groups.map((g) => g.id).filter(isPacked);
  packed.sort((a, b) => best.placed.get(b)!.w * best.placed.get(b)!.h - best.placed.get(a)!.w * best.placed.get(a)!.h);
  for (let round = 0; round < 2; round++) {
    for (const id of packed) {
      let chosen = ratioOf.get(id) ?? TARGET_RATIO;
      for (const ratio of PACK_RATIOS) {
        if (ratio === chosen) continue;
        ratioOf.set(id, ratio);
        const r = await evaluate();
        if (r.scale > best.scale * 1.001) {
          best = r;
          chosen = ratio;
        }
      }
      ratioOf.set(id, chosen);
    }
  }
  placed = best!.placed;

  const nodes: Record<string, Box> = {};
  const groups: Record<string, Box> = {};
  const walk = (id: string, ox: number, oy: number) => {
    for (const [c, p] of placed.get(id)!.pos) {
      const size = sizeOf(c);
      const box = { x: ox + p.x, y: oy + p.y, w: size.w, h: groupIds.has(c) ? size.h : nodeH.get(c)! };
      if (groupIds.has(c)) {
        groups[c] = box;
        walk(c, box.x, box.y);
      } else nodes[c] = box;
    }
  };
  walk(ROOT, 0, 0);

  let width = placed.get(ROOT)!.w;
  let height = placed.get(ROOT)!.h;

  const groupLabelAreas = d.groups
    .filter((g) => groups[g.id])
    .map((g) => ({ x: groups[g.id].x, y: groups[g.id].y, w: groupLabelWidth(g.label) + 20, h: GROUP_LABEL_H - 2 }));
  const edges = routeEdges({
    nodes,
    groups: Object.values(groups),
    blocked: groupLabelAreas,
    edges: d.edges,
    width,
    height,
    portY: NODE_PORT_Y,
  });
  for (const pts of Object.values(edges)) {
    for (const p of pts) {
      width = Math.max(width, p.x + CANVAS_PAD);
      height = Math.max(height, p.y + CANVAS_PAD);
    }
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
