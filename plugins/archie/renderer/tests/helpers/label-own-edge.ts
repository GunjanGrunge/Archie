import type { Box, Layout } from "../../src/layout.js";

type P = { x: number; y: number };

/** Distance from a point to the segment a-b. */
export function pointSegment(p: P, a: P, b: P): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const segsOverlapBox = (a: P, b: P, r: Box) => {
  // true when the segment intersects the rectangle (Liang-Barsky)
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - r.x],
    [dx, r.x + r.w - a.x],
    [-dy, a.y - r.y],
    [dy, r.y + r.h - a.y],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return true;
};

/** Distance from a rectangle to a segment (0 when they touch or cross). */
export function boxSegment(r: Box, a: P, b: P): number {
  if (segsOverlapBox(a, b, r)) return 0;
  const corners: P[] = [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
  let best = Infinity;
  for (const c of corners) best = Math.min(best, pointSegment(c, a, b));
  for (const p of [a, b]) {
    const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w));
    const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h));
    best = Math.min(best, Math.hypot(dx, dy));
  }
  return best;
}

export const polylineDistanceToPoint = (pts: P[], p: P) => Math.min(...pts.slice(1).map((q, i) => pointSegment(p, pts[i], q)));
export const polylineDistanceToBox = (pts: P[], r: Box) => Math.min(...pts.slice(1).map((q, i) => boxSegment(r, pts[i], q)));

export interface LabelAttachment {
  edge: string;
  /** distance from the label box to its own edge polyline */
  own: number;
  /** the edge whose polyline is nearest the label's centre, and that distance */
  nearest: string;
  nearestDist: number;
  /** distance from the label's centre to its own polyline */
  ownCentre: number;
}

/** For each label: how far it is from its own edge, and which edge is nearest its centre. */
export function labelAttachments(layout: Layout, boxes: Record<string, Box>): LabelAttachment[] {
  const out: LabelAttachment[] = [];
  for (const id of Object.keys(boxes).sort()) {
    const b = boxes[id];
    const c = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const own = polylineDistanceToBox(layout.edges[id], b);
    const ownCentre = polylineDistanceToPoint(layout.edges[id], c);
    let nearest = id;
    let nearestDist = ownCentre;
    for (const eid of Object.keys(layout.edges).sort()) {
      if (eid === id || layout.edges[eid].length < 2) continue;
      const dist = polylineDistanceToPoint(layout.edges[eid], c);
      if (dist < nearestDist - 1e-9) {
        nearest = eid;
        nearestDist = dist;
      }
    }
    out.push({ edge: id, own, nearest, nearestDist, ownCentre });
  }
  return out;
}

/** Labels farther than `maxOwn` px from their own edge, or whose centre is clearly nearer to another edge (by more than `tie` px). */
export function misattached(a: LabelAttachment[], maxOwn = 14, tie = 4): LabelAttachment[] {
  return a.filter((l) => l.own > maxOwn + 1e-6 || (l.nearest !== l.edge && l.ownCentre - l.nearestDist > tie + 1e-6));
}
