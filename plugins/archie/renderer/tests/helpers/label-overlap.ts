import { groupLabelWidth, type Box, type Layout } from "../../src/layout.js";
import type { Diagram } from "../../src/schema.js";

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const shrink = (b: Box, d: number): Box => ({ x: b.x + d, y: b.y + d, w: b.w - 2 * d, h: b.h - 2 * d });

export interface LabelOverlap {
  edge: string;
  kind: "node" | "label" | "group-title";
  with: string;
}

/**
 * Every place where an edge label's box intersects a node's FULL box (icon and wrapped label text), another
 * label's box, or a group title's box, beyond `tolerance` pixels. `layout` and `boxes` share coordinates.
 */
export function labelOverlaps(d: Diagram, layout: Layout, boxes: Record<string, Box>, tolerance = 1): LabelOverlap[] {
  const out: LabelOverlap[] = [];
  const ids = Object.keys(boxes).sort();
  for (const id of ids) {
    const lab = shrink(boxes[id], tolerance);
    for (const n of d.nodes) {
      const nb = layout.nodes[n.id];
      if (nb && overlaps(lab, nb)) out.push({ edge: id, kind: "node", with: n.id });
    }
    for (const g of d.groups) {
      const gb = layout.groups[g.id];
      if (gb && overlaps(lab, { x: gb.x, y: gb.y, w: groupLabelWidth(g.label) + 20, h: 26 })) out.push({ edge: id, kind: "group-title", with: g.id });
    }
    for (const other of ids) {
      if (other > id && overlaps(lab, shrink(boxes[other], tolerance))) out.push({ edge: id, kind: "label", with: other });
    }
  }
  return out;
}
