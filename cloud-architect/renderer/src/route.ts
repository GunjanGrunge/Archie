// Orthogonal edge router used after the nested layout.
//
// 1. Every edge is routed by A* on a sparse grid around node boxes and group titles; crossing a group border,
//    bending and running on or near a line another edge uses all cost extra.
// 2. Separation: parallel stretches of different edges closer than MIN_SEP get their own tracks (nudging);
//    when a corridor has no room, one of its edges is rerouted (bounded, deterministic budget).
// 3. Floor: whatever is still too close is spread with the largest gap that fits, down to FLOOR_SEP; edges
//    that share a source or target node may share a trunk.

export interface Pt {
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RouteInput {
  /** Node boxes by id (whole pixels). Edges leave and enter on the box border. */
  nodes: Record<string, Rect>;
  /** Group boxes, nested or disjoint: crossing their border costs extra, so routes do not weave in and out. */
  groups: Rect[];
  /** Areas no edge may pass through (group titles). */
  blocked: Rect[];
  edges: { id: string; from: string; to: string }[];
  width: number;
  height: number;
  /** Distance from a node box's top to the y of its left and right ports (the icon centre). */
  portY: number;
}

/** Work done by the last routeEdges call (for tests: the search effort must stay bounded). */
export const routeStats = {
  searches: 0,
  expansions: 0,
  reroutes: 0,
  failedReroutes: 0,
  gridPoints: 0,
  /** Pairs of edges that share no node and still run closer than FLOOR_SEP (must be 0). */
  floorViolations: 0,
  /** Grid occupancy matches the routes in place (checked at the end of every call). */
  usageConsistent: true,
};
/** Test hooks: make every reroute fail, to exercise the restore path. */
export const routeTestHooks = { failReroutes: false };

const NODE_MARGIN = 10; // routes keep this far from nodes they do not connect
const GROUP_LANE = 12; // lanes just inside and outside group borders
const BEND = 48; // cost of one bend, in pixels of length
const GROUP_CROSS = 150; // cost of crossing one group border
const SHARE = 1.5; // extra cost factor for running on, or within MIN_SEP of, a line another edge uses
const CROSS = 24; // cost of crossing another edge
const SIDE_PORT = 16; // extra cost for leaving or entering through the top or bottom of a node
const BORDER_CLEAR = 5; // no route runs closer than this to a parallel group border
const MIN_LINE_GAP = 5; // closest two parallel grid lines may be
/** Smallest distance between parallel stretches of two different edges; closer lines read as one. */
export const MIN_SEP = 10;
/** Distance that is never undercut by edges that do not share a node (when MIN_SEP does not fit). */
export const FLOOR_SEP = 4;
const PORT_SEP = 14; // between two edges ending on the same side of one node, so arrowheads stay apart
const PORT_INSET = 6; // an edge meets a node side at least this far from the side's ends
const NODE_CLEAR = 3; // nudged lines keep this far from nodes they pass
const NUDGE_RANGE = 80; // furthest a group of tracks is shifted to find room
const SCAN = 40; // furthest one track is pushed past its ideal place to find room
const NUDGE_PASSES = 6;
const BUCKET = 64; // bucket size of the stretch index used while nudging
const REROUTE_PER_CONFLICT = 3; // reroute budget: attempts per conflict left after the first nudge ...
const REROUTE_MAX = 60; // ... and at most this many in all
const FLOOR_ATTEMPTS = 4; // rounds of last-resort reroutes for lines that still touch
const CANVAS_CLEAR = 8; // nudged lines stay this far inside the canvas
const STRAIGHT_BORDER_CLEAR = 10; // a line moved by the straighten pass stays this far from group borders
const EXACT_LIMIT = 50000; // states an exact search may expand before the faster search takes over
const FAST_WEIGHT = 1.3;
const WINDOW_MARGIN = 160; // first search window around a route's two nodes, in pixels ...
const WINDOW_GROW = 0.25; // ... plus this share of the distance between them

/** True when segment a-b runs parallel to and within `clear` of one of r's sides, overlapping it. */
function alongBorder(ax: number, ay: number, bx: number, by: number, r: Rect, clear: number): boolean {
  if (ay === by) {
    const overlaps = Math.max(ax, bx) > r.x && Math.min(ax, bx) < r.x + r.w;
    return overlaps && (Math.abs(ay - r.y) < clear || Math.abs(ay - (r.y + r.h)) < clear);
  }
  const overlaps = Math.max(ay, by) > r.y && Math.min(ay, by) < r.y + r.h;
  return overlaps && (Math.abs(ax - r.x) < clear || Math.abs(ax - (r.x + r.w)) < clear);
}

const DX = [1, -1, 0, 0];
const DY = [0, 0, 1, -1];
const OPP = [1, 0, 3, 2];

class Heap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size() {
    return this.keys.length;
  }
  push(key: number, val: number) {
    const k = this.keys,
      v = this.vals;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): number {
    const k = this.keys,
      v = this.vals;
    const top = v[0];
    const lk = k.pop()!,
      lv = v.pop()!;
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

/**
 * Grid lines from candidate coordinates. Lines closer than MIN_LINE_GAP are merged (two routes on them would
 * look like one thick line), except that port coordinates (`keep`) are always kept exactly.
 */
function coords(values: number[], keep: number[], lo: number, hi: number): number[] {
  const must = new Set(keep);
  const all = [...new Set([...values, ...keep])].filter((v) => v >= lo && v <= hi).sort((a, b) => a - b);
  const sorted: number[] = [];
  for (const v of all) {
    const last = sorted[sorted.length - 1];
    if (last !== undefined && v - last < MIN_LINE_GAP) {
      if (must.has(v) && !must.has(last)) sorted[sorted.length - 1] = v;
      else if (must.has(v)) sorted.push(v);
      continue;
    }
    sorted.push(v);
  }
  const out: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    out.push(sorted[i]);
    // A centre line in every wide channel, so routes run down the middle of gaps.
    if (i + 1 < sorted.length && sorted[i + 1] - sorted[i] > 2 * NODE_MARGIN + 8) out.push((sorted[i] + sorted[i + 1]) / 2);
  }
  return out;
}

function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    if (out.length && out[out.length - 1].x === p.x && out[out.length - 1].y === p.y) continue;
    if (out.length >= 2) {
      const a = out[out.length - 2],
        b = out[out.length - 1];
      if ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) out.pop();
    }
    out.push(p);
  }
  return out;
}

/** Lines within `d` of each line, per axis: index lists into the same sorted coordinate array. */
function neighbours(vals: number[], d: number): number[][] {
  return vals.map((v, i) => {
    const out: number[] = [];
    for (let j = i - 1; j >= 0 && v - vals[j] < d; j--) out.push(j);
    for (let j = i + 1; j < vals.length && vals[j] - v < d; j++) out.push(j);
    return out;
  });
}

/** First index with vals[i] > v (vals sorted ascending). */
function upper(vals: number[], v: number): number {
  let lo = 0,
    hi = vals.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (vals[m] <= v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

interface RouteRec {
  id: string;
  from: string;
  to: string;
  fromBox: Rect;
  toBox: Rect;
  pts: Pt[];
  /** The grid route the edge occupies in the search tables (before nudging); none for a fallback route. */
  grid?: Pt[];
}

/**
 * Routes every edge; the result maps edge id to absolute polyline points. The first point lies on the source
 * node's border and the last on the target node's border, and the segment touching a node is perpendicular to
 * that side.
 */
export function routeEdges(input: RouteInput): Record<string, Pt[]> {
  const { nodes, groups, blocked, portY } = input;
  routeStats.searches = routeStats.expansions = routeStats.reroutes = routeStats.failedReroutes = 0;
  const nodeIds = Object.keys(nodes);
  const nodeList = nodeIds.map((id) => nodes[id]);
  const nodeIndex = new Map(nodeIds.map((id, i) => [id, i]));

  const xsIn: number[] = [GROUP_LANE, input.width - GROUP_LANE];
  const ysIn: number[] = [GROUP_LANE, input.height - GROUP_LANE];
  const xPorts: number[] = [];
  const yPorts: number[] = [];
  for (const b of nodeList) {
    xPorts.push(b.x, b.x + b.w, b.x + b.w / 2);
    yPorts.push(b.y, b.y + b.h, b.y + portY);
    xsIn.push(b.x - NODE_MARGIN, b.x + b.w + NODE_MARGIN);
    ysIn.push(b.y - NODE_MARGIN, b.y + b.h + NODE_MARGIN);
  }
  for (const g of groups) {
    xsIn.push(g.x - GROUP_LANE, g.x + GROUP_LANE, g.x + g.w - GROUP_LANE, g.x + g.w + GROUP_LANE);
    ysIn.push(g.y - GROUP_LANE, g.y + GROUP_LANE, g.y + g.h - GROUP_LANE, g.y + g.h + GROUP_LANE);
  }
  for (const r of blocked) {
    xsIn.push(r.x + r.w + NODE_MARGIN);
    ysIn.push(r.y + r.h + NODE_MARGIN);
  }
  const xs = coords(xsIn, xPorts, 0, input.width);
  const ys = coords(ysIn, yPorts, 0, input.height);
  const NX = xs.length,
    NY = ys.length,
    NP = NX * NY;
  routeStats.gridPoints = NP;
  const xIndex = new Map(xs.map((v, i) => [v, i]));
  const yIndex = new Map(ys.map((v, i) => [v, i]));
  const nearX = neighbours(xs, MIN_SEP);
  const nearY = neighbours(ys, MIN_SEP);

  // ---------------------------------------------------------------------------------------------------------
  // Link table. Per link (point p to its +x or +y neighbour): owner -1 free, -2 never usable, k >= 0 usable only
  // by edges of node k; crossings = group borders the link crosses. Built row by row (and column by column)
  // against only the boxes that reach that row, instead of every box for every link.
  const owner = [new Int32Array(NP).fill(-1), new Int32Array(NP).fill(-1)];
  const crossings = [new Uint8Array(NP), new Uint8Array(NP)];
  const nodeIdx = nodeList.map((_, k) => k);
  for (let axis = 0; axis < 2; axis++) {
    const lines = axis === 0 ? ys : xs; // the fixed coordinate of the links
    const along = axis === 0 ? xs : ys; // the varying coordinate
    const lo = (r: Rect) => (axis === 0 ? r.y : r.x);
    const len = (r: Rect) => (axis === 0 ? r.h : r.w);
    const alo = (r: Rect) => (axis === 0 ? r.x : r.y);
    const alen = (r: Rect) => (axis === 0 ? r.w : r.h);
    for (let li = 0; li < lines.length; li++) {
      const c = lines[li];
      const rowNodes = nodeIdx.filter((k) => c > lo(nodeList[k]) - NODE_MARGIN && c < lo(nodeList[k]) + len(nodeList[k]) + NODE_MARGIN);
      const rowBlocked = blocked.filter((r) => c > lo(r) && c < lo(r) + len(r));
      const rowBorders = groups.filter((g) => Math.abs(c - lo(g)) < BORDER_CLEAR || Math.abs(c - lo(g) - len(g)) < BORDER_CLEAR);
      const rowGroups = groups.filter((g) => c > lo(g) && c < lo(g) + len(g));
      for (let ai = 0; ai < along.length; ai++) {
        const p = axis === 0 ? ai + li * NX : li + ai * NX;
        if (ai + 1 >= along.length) {
          owner[axis][p] = -2;
          continue;
        }
        const a = along[ai],
          b = along[ai + 1],
          m = (a + b) / 2;
        let o = -1;
        for (const k of rowNodes) {
          const n = nodeList[k];
          const nlo = alo(n),
            nhi = alo(n) + alen(n);
          const closed = m >= nlo && m <= nhi && c >= lo(n) && c <= lo(n) + len(n);
          if (closed) {
            o = -2;
            break;
          }
          if (m > nlo - NODE_MARGIN && m < nhi + NODE_MARGIN) o = o === -1 ? k : -2;
          if (o === -2) break;
        }
        if (o !== -2) for (const r of rowBlocked) if (m > alo(r) && m < alo(r) + alen(r)) o = -2;
        // Never run along a group border: the edge would vanish into the border line.
        if (o !== -2) for (const g of rowBorders) if (Math.max(a, b) > alo(g) && Math.min(a, b) < alo(g) + alen(g)) o = -2;
        owner[axis][p] = o;
        let cr = 0;
        for (const g of rowGroups) {
          const ina = a > alo(g) && a < alo(g) + alen(g);
          const inb = b > alo(g) && b < alo(g) + alen(g);
          if (ina !== inb) cr++;
        }
        crossings[axis][p] = cr;
      }
    }
  }

  // Innermost group of every grid point, for the search heuristic (crossing borders is expensive).
  const gParent = groups.map((g, gi) => {
    let best = -1;
    groups.forEach((h, hi) => {
      if (hi === gi || h.w * h.h <= g.w * g.h) return;
      if (h.x <= g.x && h.y <= g.y && h.x + h.w >= g.x + g.w && h.y + h.h >= g.y + g.h)
        if (best === -1 || h.w * h.h < groups[best].w * groups[best].h) best = hi;
    });
    return best;
  });
  const gDepth = groups.map((_, gi) => {
    let d = 0;
    for (let p = gParent[gi]; p !== -1; p = gParent[p]) d++;
    return d;
  });
  const inner = new Int16Array(NP).fill(-1);
  [...groups.keys()]
    .sort((a, b) => gDepth[a] - gDepth[b])
    .forEach((gi) => {
      const g = groups[gi];
      for (let i = upper(xs, g.x); i < NX && xs[i] < g.x + g.w; i++)
        for (let j = upper(ys, g.y); j < NY && ys[j] < g.y + g.h; j++) inner[i + j * NX] = gi;
    });
  const groupDist = (a: number, b: number) => {
    let n = 0;
    while (a !== b) {
      if (a !== -1 && (b === -1 || gDepth[a] >= gDepth[b])) a = gParent[a];
      else b = gParent[b];
      n++;
    }
    return n;
  };

  // ---------------------------------------------------------------------------------------------------------
  // Search state. Arrays are reset by stamping, so a search touches only the states it visits.
  const usage = [new Uint16Array(NP), new Uint16Array(NP)];
  const through = [new Uint16Array(NP), new Uint16Array(NP)]; // edges passing a point along axis 0 (x) / 1 (y)
  const usedBy = new Map<string, { axis: number; link: number; p: number; q: number }[]>();
  const dist = new Float64Array(NP * 4);
  const prev = new Int32Array(NP * 4);
  const stamp = new Uint32Array(NP * 4);
  const closed = new Uint32Array(NP * 4);
  const hStamp = new Uint32Array(NP);
  const hVal = new Float64Array(NP);
  let version = 0;

  const portsOf = (k: number) => {
    const b = nodeList[k];
    // [x, y, outward direction, extra cost]
    return [
      [b.x + b.w, b.y + portY, 0, 0],
      [b.x, b.y + portY, 1, 0],
      [b.x + b.w / 2, b.y + b.h, 2, SIDE_PORT],
      [b.x + b.w / 2, b.y, 3, SIDE_PORT],
    ].map(([x, y, dir, extra]) => ({ p: xIndex.get(x)! + yIndex.get(y)! * NX, dir, extra }));
  };

  const linkOf = (p: number, d: number): [number, number] => {
    // axis, index of the link between p and its neighbour in direction d
    if (d === 0) return [0, p];
    if (d === 1) return [0, p - 1];
    if (d === 2) return [1, p];
    return [1, p - NX];
  };

  /** Avoidance for a reroute: extra cost (soft) or no entry (hard) on the given links. */
  type Avoid = { links: Set<number>; hard: boolean };
  const avoidKey = (axis: number, link: number) => axis * NP + link;

  /**
   * The search first stays inside a window around the two nodes (routes rarely need to go far outside it)
   * and only searches the whole grid when no route exists inside the window.
   */
  function search(id: string, s: number, t: number, avoid?: Avoid): Pt[] | undefined {
    const a = nodeList[s],
      b = nodeList[t];
    const x0 = Math.min(a.x, b.x),
      y0 = Math.min(a.y, b.y),
      x1 = Math.max(a.x + a.w, b.x + b.w),
      y1 = Math.max(a.y + a.h, b.y + b.h);
    const m = WINDOW_MARGIN + WINDOW_GROW * Math.max(x1 - x0, y1 - y0);
    const win = [upper(xs, x0 - m) - 1, upper(xs, x1 + m), upper(ys, y0 - m) - 1, upper(ys, y1 + m)];
    // Exact search with a work limit; when that is not enough, a faster search that may accept a route up to
    // FAST_WEIGHT times the best cost. Both are deterministic: the limit counts expanded states, not time.
    return (
      searchIn(id, s, t, avoid, win, 1, EXACT_LIMIT) ??
      searchIn(id, s, t, avoid, win, FAST_WEIGHT, Infinity) ??
      (win[0] > 0 || win[1] < NX || win[2] > 0 || win[3] < NY ? searchIn(id, s, t, avoid, undefined, FAST_WEIGHT, Infinity) : undefined)
    );
  }

  function searchIn(id: string, s: number, t: number, avoid: Avoid | undefined, win: number[] | undefined, weight: number, limit: number): Pt[] | undefined {
    routeStats.searches++;
    let expanded = 0;
    const [wi0, wi1, wj0, wj1] = win ?? [-1, NX, -1, NY];
    version++;
    const targets = portsOf(t);
    const goalState = targets.map((q) => q.p * 4 + OPP[q.dir]);
    const goalExtra = targets.map((q) => q.extra);
    const tx = targets.map((q) => xs[q.p % NX]),
      ty = targets.map((q) => ys[Math.floor(q.p / NX)]);
    const tGroup = inner[targets[0].p];
    // Admissible estimate: distance to the nearest target port, one bend if no straight line reaches it, and
    // every group border that separates the point from the target. Cached per point for this search.
    const h = (p: number) => {
      if (hStamp[p] === version) return hVal[p];
      const x = xs[p % NX],
        y = ys[(p / NX) | 0];
      let m = Infinity;
      for (let i = 0; i < 4; i++) {
        const v = Math.abs(x - tx[i]) + Math.abs(y - ty[i]) + (x !== tx[i] && y !== ty[i] ? BEND : 0);
        if (v < m) m = v;
      }
      m += GROUP_CROSS * groupDist(inner[p], tGroup);
      hStamp[p] = version;
      hVal[p] = m;
      return m;
    };
    const heap = new Heap();
    for (const q of portsOf(s)) {
      const st = q.p * 4 + q.dir;
      stamp[st] = version;
      dist[st] = q.extra;
      prev[st] = -1;
      heap.push(q.extra + weight * h(q.p), st);
    }
    const avoidLinks = avoid?.links;
    const hard = avoid?.hard ?? false;
    let found = -1;
    while (heap.size) {
      const st = heap.pop();
      if (closed[st] === version) continue; // already expanded with its best cost
      closed[st] = version;
      routeStats.expansions++;
      if (++expanded > limit) return undefined;
      if (st === goalState[0] || st === goalState[1] || st === goalState[2] || st === goalState[3]) {
        found = st;
        break;
      }
      const p = st >> 2,
        d = st & 3;
      const g = dist[st];
      const isStart = prev[st] === -1;
      const i = p % NX,
        j = (p - i) / NX;
      for (let nd = 0; nd < 4; nd++) {
        if (nd === OPP[d]) continue;
        // An edge leaves its node straight out of the port, never sideways along the node's border.
        if (nd !== d && isStart) continue;
        const ni = i + DX[nd],
          nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue;
        if (ni <= wi0 || ni >= wi1 || nj <= wj0 || nj >= wj1) continue;
        const axis = nd < 2 ? 0 : 1;
        const link = nd === 0 ? p : nd === 1 ? p - 1 : nd === 2 ? p : p - NX;
        const o = owner[axis][link];
        if (o !== -1 && o !== s && o !== t) continue;
        const avoided = avoidLinks !== undefined && avoidLinks.has(axis * NP + link);
        if (avoided && hard) continue;
        const q = ni + nj * NX;
        const ns = q * 4 + nd;
        if (closed[ns] === version) continue;
        let len: number, crowd: number;
        if (axis === 0) {
          len = Math.abs(xs[ni] - xs[i]);
          const li = ni < i ? ni : i;
          crowd = usage[0][li + j * NX];
          for (const j2 of nearY[j]) crowd += usage[0][li + j2 * NX];
        } else {
          len = Math.abs(ys[nj] - ys[j]);
          const lj = nj < j ? nj : j;
          crowd = usage[1][i + lj * NX];
          for (const i2 of nearX[i]) crowd += usage[1][i2 + lj * NX];
        }
        let cost = len * (1 + SHARE * (crowd < 3 ? crowd : 3)) + GROUP_CROSS * crossings[axis][link];
        if (avoided) cost += len * 6 + 200;
        if (nd !== d) cost += BEND;
        if (through[1 - axis][q]) cost += CROSS;
        for (let k = 0; k < 4; k++) if (ns === goalState[k]) cost += goalExtra[k];
        const total = g + cost;
        if (stamp[ns] !== version || total < dist[ns]) {
          stamp[ns] = version;
          dist[ns] = total;
          prev[ns] = st;
          heap.push(total + weight * h(q), ns);
        }
      }
    }
    if (found < 0) return undefined;
    const states: number[] = [];
    for (let st = found; st !== -1; st = prev[st]) states.push(st);
    states.reverse();
    const pts: Pt[] = [];
    const used: { axis: number; link: number; p: number; q: number }[] = [];
    for (let k = 0; k < states.length; k++) {
      const p = states[k] >> 2;
      pts.push({ x: xs[p % NX], y: ys[Math.floor(p / NX)] });
      if (k > 0) {
        const d = states[k] & 3;
        const [axis, link] = linkOf(p, OPP[d]);
        used.push({ axis, link, p, q: states[k - 1] >> 2 });
      }
    }
    for (const u of used) {
      usage[u.axis][u.link]++;
      through[u.axis][u.p]++;
      through[u.axis][u.q]++;
    }
    usedBy.set(id, used);
    return simplify(pts);
  }

  type Used = { axis: number; link: number; p: number; q: number }[];
  /** Gives up a route's grid occupancy and returns it, so that it can be taken back if a reroute fails. */
  function release(id: string): Used {
    const used = usedBy.get(id) ?? [];
    for (const u of used) {
      usage[u.axis][u.link]--;
      through[u.axis][u.p]--;
      through[u.axis][u.q]--;
    }
    usedBy.delete(id);
    return used;
  }
  function acquire(id: string, used: Used) {
    for (const u of used) {
      usage[u.axis][u.link]++;
      through[u.axis][u.p]++;
      through[u.axis][u.q]++;
    }
    usedBy.set(id, used);
  }

  /** Grid links within `d` of the segments of a route (parallel to them, overlapping their span). */
  const linksNear = (pts: Pt[], d: number, into: Set<number>) => {
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k],
        b = pts[k + 1];
      const horizontal = a.y === b.y;
      const [cs, as] = horizontal ? [ys, xs] : [xs, ys];
      const c = horizontal ? a.y : a.x;
      const lo = horizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
        hi = horizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
      for (let ci = Math.max(0, upper(cs, c - d) - 1); ci < cs.length && cs[ci] < c + d; ci++) {
        if (Math.abs(cs[ci] - c) >= d) continue;
        for (let ai = Math.max(0, upper(as, lo) - 1); ai + 1 < as.length && as[ai] < hi; ai++) {
          if (as[ai + 1] <= lo) continue;
          const p = horizontal ? ai + ci * NX : ci + ai * NX;
          into.add(avoidKey(horizontal ? 0 : 1, p));
        }
      }
    }
  };

  // ---------------------------------------------------------------------------------------------------------
  const order = input.edges
    .filter((e) => nodeIndex.has(e.from) && nodeIndex.has(e.to))
    .map((e) => {
      const a = nodes[e.from],
        b = nodes[e.to];
      return { e, len: Math.abs(a.x - b.x) + Math.abs(a.y - b.y) };
    })
    .sort((p, q) => p.len - q.len || (p.e.id < q.e.id ? -1 : 1))
    .map(({ e }) => e);
  const recs: RouteRec[] = order.map((e) => ({ id: e.id, from: e.from, to: e.to, fromBox: nodes[e.from], toBox: nodes[e.to], pts: [] }));

  const route = (ri: number, avoid?: Avoid): boolean => {
    const r = recs[ri];
    const s = nodeIndex.get(r.from)!,
      t = nodeIndex.get(r.to)!;
    const pts = s !== t ? search(r.id, s, t, avoid) : undefined;
    if (!pts && avoid) return false;
    r.pts = pts ?? fallback(nodeList[s], nodeList[t]);
    r.grid = pts ? pts.map((p) => ({ ...p })) : undefined;
    return true;
  };
  recs.forEach((_, ri) => route(ri));

  /** Reroutes one edge; when no route is found, the old route and its grid occupancy are kept. */
  const reroute = (ri: number, avoid: Avoid): boolean => {
    routeStats.reroutes++;
    const r = recs[ri];
    const oldPts = r.pts,
      oldGrid = r.grid;
    const oldUsed = release(r.id);
    if (!routeTestHooks.failReroutes && route(ri, avoid)) return true;
    r.pts = oldPts;
    r.grid = oldGrid;
    acquire(r.id, oldUsed);
    routeStats.failedReroutes++;
    return false;
  };
  const snapshot = () => ({ pts: recs.map((r) => r.pts), grid: recs.map((r) => r.grid), used: recs.map((r) => usedBy.get(r.id) ?? []) });
  const restore = (snap: ReturnType<typeof snapshot>) => {
    recs.forEach((r, i) => {
      release(r.id);
      r.pts = snap.pts[i];
      r.grid = snap.grid[i];
      if (r.grid) acquire(r.id, snap.used[i]);
    });
  };

  const env: Env = { nodes: nodeList, groups, blocked, width: input.width, height: input.height };
  const prefer = (a: Seg, b: Seg) => (a.port && a.port === b.port ? PORT_SEP : MIN_SEP);

  // Separation with rerouting: the budget depends only on the number of conflicts, never on time.
  let conflicts = separate(recs, env, prefer);
  let budget = Math.min(REROUTE_MAX, REROUTE_PER_CONFLICT * conflicts.length);
  // Keep the best state seen: a round of reroutes can make things worse.
  let best = { count: conflicts.length, snap: snapshot() };
  let stale = 0;
  for (let round = 0; conflicts.length && budget > 0 && stale < 3; round++) {
    for (const c of conflicts) {
      if (budget <= 0) break;
      budget--;
      // alternate which side of a conflict moves: the later edge, then an earlier one
      const [victim, keep] = round % 2 === 0 ? [c.late, c.early] : [c.early[0], [c.late]];
      const avoid: Avoid = { links: new Set(), hard: false };
      for (const o of keep) linksNear(recs[o].pts, MIN_SEP, avoid.links);
      reroute(victim, avoid);
    }
    conflicts = separate(recs, env, prefer);
    if (conflicts.length < best.count) {
      best = { count: conflicts.length, snap: snapshot() };
      stale = 0;
    } else stale++;
  }
  if (conflicts.length > best.count) {
    restore(best.snap);
    conflicts = separate(recs, env, prefer);
  }

  // Floor: what is still too close gets the largest gap that fits; edges sharing a node may share a trunk.
  const sharesNode = (a: Seg, b: Seg) => recs[a.ri].from === recs[b.ri].from || recs[a.ri].to === recs[b.ri].to;
  const floorAt = (sep: number) => (a: Seg, b: Seg) => (sharesNode(a, b) ? 0 : Math.min(prefer(a, b), sep));
  for (const sep of [8, 6, FLOOR_SEP]) {
    conflicts = separate(recs, env, floorAt(sep));
    if (!conflicts.length) break;
  }
  // Last resort for lines that still touch: reroute one of the two edges, with no entry within FLOOR_SEP of the
  // stretches it touches (only those, so that its own ports stay reachable); then nudge at the floor again.
  for (let attempt = 0; conflicts.length && attempt < FLOOR_ATTEMPTS; attempt++) {
    for (const c of conflicts.slice(0, REROUTE_MAX)) {
      const tryOne = (victim: number, others: Pt[][]) => {
        const avoid: Avoid = { links: new Set(), hard: true };
        // the touching stretch, lengthened by END_GAP at both ends: lines that only meet end to end also count
        for (const [a, b] of others) {
          const h = a.y === b.y;
          const lo = h ? Math.min(a.x, b.x) - END_GAP : Math.min(a.y, b.y) - END_GAP;
          const hi = h ? Math.max(a.x, b.x) + END_GAP : Math.max(a.y, b.y) + END_GAP;
          linksNear(h ? [{ x: lo, y: a.y }, { x: hi, y: a.y }] : [{ x: a.x, y: lo }, { x: a.x, y: hi }], FLOOR_SEP + 1, avoid.links);
        }
        return reroute(victim, avoid);
      };
      if (attempt % 2 === 0) tryOne(c.late, c.earlySegs) || tryOne(c.early[0], c.lateSegs);
      else tryOne(c.early[0], c.lateSegs) || tryOne(c.late, c.earlySegs);
    }
    conflicts = separate(recs, env, floorAt(FLOOR_SEP));
  }

  // Straighten: remove jogs (an edge stepping to another line and back) where that breaks no rule.
  straighten(recs, env, prefer);

  routeStats.floorViolations = conflicts.length;
  routeStats.usageConsistent = checkUsage();
  const out: Record<string, Pt[]> = {};
  for (const r of recs) out[r.id] = r.pts;
  return out;

  /** Debug invariant: the occupancy tables equal the sum of the grid links of the routes in place. */
  /**
   * Debug invariant, recounted independently of the bookkeeping: rasterise the grid route of every edge in
   * place onto grid links and compare with the occupancy table; every edge with a grid route must also hold
   * its occupancy record.
   */
  function checkUsage(): boolean {
    const u = [new Int32Array(NP), new Int32Array(NP)];
    for (const r of recs) {
      if (!r.grid) continue;
      if (!usedBy.has(r.id)) return false;
      for (let k = 0; k + 1 < r.grid.length; k++) {
        const a = r.grid[k],
          b = r.grid[k + 1];
        const ai = xIndex.get(a.x),
          aj = yIndex.get(a.y),
          bi = xIndex.get(b.x),
          bj = yIndex.get(b.y);
        if (ai === undefined || aj === undefined || bi === undefined || bj === undefined) return false;
        if (aj === bj) for (let i = Math.min(ai, bi); i < Math.max(ai, bi); i++) u[0][i + aj * NX]++;
        else for (let j = Math.min(aj, bj); j < Math.max(aj, bj); j++) u[1][ai + j * NX]++;
      }
    }
    for (let axis = 0; axis < 2; axis++) for (let i = 0; i < NP; i++) if (u[axis][i] !== usage[axis][i]) return false;
    return true;
  }
}

/** Straight three-segment route used only when no grid path exists. */
function fallback(a: Rect, b: Rect): Pt[] {
  const start = { x: a.x + a.w, y: a.y + Math.round(a.h / 2) };
  if (a === b) {
    const r = start.x + 24;
    return [start, { x: r, y: start.y }, { x: r, y: a.y - 16 }, { x: a.x + a.w / 2, y: a.y - 16 }, { x: a.x + a.w / 2, y: a.y }];
  }
  const end = { x: b.x, y: b.y + Math.round(b.h / 2) };
  const mx = (start.x + end.x) / 2;
  return simplify([start, { x: mx, y: start.y }, { x: mx, y: end.y }, end]);
}

// -------------------------------------------------------------------------------------------------------------
// Separation (nudging)

interface Env {
  nodes: Rect[];
  groups: Rect[];
  blocked: Rect[];
  width: number;
  height: number;
}

interface Conflict {
  late: number;
  early: number[];
  /** The conflicting stretches of the earlier and of the later edge, as point pairs. */
  earlySegs: Pt[][];
  lateSegs: Pt[][];
}

interface Seg {
  ri: number;
  k: number;
  horizontal: boolean;
  c: number;
  lo: number;
  hi: number;
  key: number;
  /** The node this segment touches when it is the first or last one of its route. */
  port?: Rect;
}

const overlapLen = (a: { lo: number; hi: number }, b: { lo: number; hi: number }) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);
/**
 * Two stretches on (nearly) one line are close when they overlap; when one of them ends at a node, also when
 * they are END_GAP or less apart end to end (otherwise the line seems to continue into the other edge).
 */
const END_GAP = 12;
const near = (a: Seg, b: Seg) => overlapLen(a, b) > (a.port || b.port ? -END_GAP : 1);

function segsOf(recs: RouteRec[]): Seg[] {
  return recs.flatMap((rec, ri) => routeSegs(rec, ri, rec.pts));
}

/** The stretches of one route (with the given points). */
function routeSegs(rec: RouteRec, ri: number, r: Pt[]): Seg[] {
  const segs: Seg[] = [];
  {
    for (let k = 0; k + 1 < r.length; k++) {
      const a = r[k],
        b = r[k + 1];
      if (a.x === b.x && a.y === b.y) continue;
      const horizontal = a.y === b.y;
      const before = r[k - 1] ?? a,
        after = r[k + 2] ?? b;
      segs.push({
        ri,
        k,
        horizontal,
        c: horizontal ? a.y : a.x,
        lo: horizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
        hi: horizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
        key: (horizontal ? before.y + after.y : before.x + after.x) + ri * 1e-6,
        port: k === 0 ? rec.fromBox : k === r.length - 2 ? rec.toBox : undefined,
      });
    }
  }
  return segs;
}

/** All pairs of stretches of different edges closer than their required separation (sweep over sorted lines). */
function conflictPairs(segs: Seg[], sepFor: (a: Seg, b: Seg) => number): [number, number][] {
  const out: [number, number][] = [];
  for (const horizontal of [true, false]) {
    const idx = segs.map((_, i) => i).filter((i) => segs[i].horizontal === horizontal).sort((a, b) => segs[a].c - segs[b].c);
    for (let x = 0; x < idx.length; x++) {
      const a = segs[idx[x]];
      for (let y = x + 1; y < idx.length && segs[idx[y]].c - a.c < PORT_SEP; y++) {
        const b = segs[idx[y]];
        if (a.ri === b.ri || !near(a, b)) continue;
        if (Math.abs(a.c - b.c) < sepFor(a, b) - 1e-6) out.push([idx[x], idx[y]]);
      }
    }
  }
  return out;
}

/**
 * Gives every group of conflicting stretches separate tracks, `sepFor` apart, as close to where they are as the
 * surroundings allow. A track is allowed only where its line and both neighbouring segments stay clear of
 * nodes, group borders, group titles and other edges' lines, where no neighbouring segment flips direction or
 * gets too short, and where an endpoint stays on its node's side. Returns the pairs that still conflict, as
 * [edge routed later, edges routed earlier it conflicts with].
 */
function separate(recs: RouteRec[], env: Env, sepFor: (a: Seg, b: Seg) => number): Conflict[] {
  for (let pass = 0; pass < NUDGE_PASSES; pass++) {
    const segs = segsOf(recs);
    const pairs = conflictPairs(segs, sepFor);
    if (!pairs.length) return [];
    // Connected groups of conflicting stretches.
    const parent = segs.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (const [a, b] of pairs) parent[find(a)] = find(b);
    const comps = new Map<number, number[]>();
    for (const [a, b] of pairs)
      for (const i of [a, b]) {
        const r = find(i);
        const list = comps.get(r) ?? [];
        if (!list.includes(i)) list.push(i);
        comps.set(r, list);
      }
    // Stretches bucketed by line position: a group only ever looks at stretches within its reach.
    const index = new Map<number, number[]>();
    const bucketKey = (horizontal: boolean, c: number) => (horizontal ? 1 : -1) * (Math.floor(c / BUCKET) * 2 + 1e6);
    segs.forEach((sg, i) => {
      const k = bucketKey(sg.horizontal, sg.c);
      const list = index.get(k);
      if (list) list.push(i);
      else index.set(k, [i]);
    });
    const REACH = NUDGE_RANGE + SCAN + PORT_SEP + 1;
    const around = (items: Seg[]): number[] => {
      const out = new Set<number>();
      for (const it of items)
        for (let b = Math.floor((it.c - REACH) / BUCKET); b <= Math.floor((it.c + REACH) / BUCKET); b++)
          for (const i of index.get(bucketKey(it.horizontal, b * BUCKET)) ?? []) out.add(i);
      return [...out].sort((a, b) => a - b);
    };
    const moved = new Set<number>(); // routes moved in this pass: their stretches are stale until the next pass
    let any = false;
    for (const members of comps.values()) {
      if (members.some((i) => moved.has(segs[i].ri))) continue;
      let set = new Set(members);
      for (let grow = 0; grow < 3; grow++) {
        const items = [...set].map((i) => segs[i]);
        const nearby = around(items);
        const others = nearby.filter((i) => !set.has(i) && !moved.has(segs[i].ri)).map((i) => segs[i]);
        const staleNear = nearby.some(
          (i) => !set.has(i) && moved.has(segs[i].ri) && items.some((it) => it.horizontal === segs[i].horizontal && overlapLen(it, segs[i]) > 1 && Math.abs(it.c - segs[i].c) < NUDGE_RANGE + SCAN),
        );
        if (staleNear) break; // decide in the next pass, with fresh positions
        if (solveGroup(items, others, recs, env, sepFor)) {
          for (const it of items) moved.add(it.ri);
          any = true;
          break;
        }
        // No room: solve together with the stretches that hem the group in.
        const reach = (grow + 2) * MIN_SEP;
        const add: number[] = [];
        for (const i of nearby) {
          const o = segs[i];
          if (set.has(i) || moved.has(o.ri)) continue;
          if (items.some((it) => it.horizontal === o.horizontal && it.ri !== o.ri && Math.abs(it.c - o.c) < reach && overlapLen(it, o) > 1)) add.push(i);
        }
        if (!add.length) break;
        set = new Set([...set, ...add]);
      }
    }
    for (const r of recs) r.pts = simplify(r.pts);
    if (!any) break;
  }
  for (const r of recs) r.pts = simplify(r.pts);
  const segs = segsOf(recs);
  const stuck = new Map<number, Conflict>();
  const segPts = (sg: Seg) => [recs[sg.ri].pts[sg.k], recs[sg.ri].pts[sg.k + 1]];
  for (const [a, b] of conflictPairs(segs, sepFor)) {
    const [l, e] = segs[a].ri > segs[b].ri ? [segs[a], segs[b]] : [segs[b], segs[a]];
    const c = stuck.get(l.ri) ?? { late: l.ri, early: [], earlySegs: [], lateSegs: [] };
    if (!c.early.includes(e.ri)) c.early.push(e.ri);
    c.earlySegs.push(segPts(e));
    c.lateSegs.push(segPts(l));
    stuck.set(l.ri, c);
  }
  return [...stuck.values()];
}

/** Free-track search for one group; applies the move and returns true when it finds room. */
function solveGroup(items: Seg[], others: Seg[], recs: RouteRec[], env: Env, sepFor: (a: Seg, b: Seg) => number): boolean {
  items.sort((a, b) => a.key - b.key);
  const gap = (i: number) => (items[i].ri === items[i - 1].ri ? 0 : sepFor(items[i], items[i - 1]));
  const rel: number[] = [0];
  for (let i = 1; i < items.length; i++) rel.push(rel[i - 1] + gap(i));
  const mid = items.reduce((s, it) => s + it.c, 0) / items.length;
  const half = rel[rel.length - 1] / 2;

  // Allowed tracks per item as sorted, disjoint closed integer intervals.
  const allowed = items.map((it) => allowedTracks(it, others, recs, env, sepFor));
  const firstAllowed = (i: number, t: number): number => {
    for (const [a, b] of allowed[i]) {
      if (t <= b) return Math.max(t, a);
    }
    return Infinity;
  };

  for (let d = 0; d <= NUDGE_RANGE; d++)
    for (const shift of d === 0 ? [0] : [d, -d]) {
      const base = Math.round(mid - half + shift);
      const tracks: number[] = [];
      let ok = true;
      for (let i = 0; i < items.length && ok; i++) {
        const ideal = base + rel[i];
        let t: number;
        if (i > 0 && items[i].ri === items[i - 1].ri) {
          t = tracks[i - 1];
          ok = firstAllowed(i, t) === t;
        } else {
          t = firstAllowed(i, i === 0 ? ideal : Math.max(ideal, tracks[i - 1] + gap(i)));
          ok = t <= ideal + SCAN;
        }
        tracks.push(t);
      }
      if (!ok) continue;
      const res = applyTracks(items, tracks, others, recs, env, sepFor);
      if (!res) continue;
      for (const [ri, pts] of res) recs[ri].pts = pts;
      return true;
    }
  return false;
}

/**
 * Integer positions where one stretch may be moved, as sorted closed intervals: within its node side (at a
 * port), keeping its neighbouring segments' direction and length, off nodes, titles and group borders along its
 * span and along its neighbours' lines, and `sepFor` away from parallel stretches outside the group.
 */
function allowedTracks(it: Seg, others: Seg[], recs: RouteRec[], env: Env, sepFor: (a: Seg, b: Seg) => number): [number, number][] {
  const r = recs[it.ri].pts;
  let lo = -1e9,
    hi = 1e9;
  const H = it.horizontal;
  // coordinate across the stretch (the one that moves) and along it
  const across = (p: Pt) => (H ? p.y : p.x);
  const alongOf = (p: Pt) => (H ? p.x : p.y);
  const rLo = (b: Rect) => (H ? b.y : b.x),
    rHi = (b: Rect) => (H ? b.y + b.h : b.x + b.w),
    aLo = (b: Rect) => (H ? b.x : b.y),
    aHi = (b: Rect) => (H ? b.x + b.w : b.y + b.h);
  const ends = [recs[it.ri].fromBox, recs[it.ri].toBox];
  // stay inside the canvas, clear of its edge
  lo = Math.max(lo, CANVAS_CLEAR);
  hi = Math.min(hi, (H ? env.height : env.width) - CANVAS_CLEAR);
  // an endpoint slides along its node's side only (a one-segment route has an endpoint at each end)
  for (const n of [it.k === 0 ? ends[0] : undefined, it.k === r.length - 2 ? ends[1] : undefined]) {
    if (!n) continue;
    lo = Math.max(lo, rLo(n) + PORT_INSET);
    hi = Math.min(hi, rHi(n) - PORT_INSET);
  }
  const forbid: [number, number][] = []; // open intervals
  // neighbouring segments: keep direction and length; their lines must not run into a node
  for (const nk of [it.k - 1, it.k + 1]) {
    if (nk < 0 || nk + 1 >= r.length) continue;
    const far = nk === it.k - 1 ? r[nk] : r[nk + 1];
    const f = across(far);
    const min = nk === 0 || nk === r.length - 2 ? 10 : 4;
    if (it.c > f) lo = Math.max(lo, f + min);
    else hi = Math.min(hi, f - min);
    const line = alongOf(far); // the neighbour runs across at this along-coordinate
    for (const n of env.nodes) {
      if (ends.includes(n) && (nk === 0 || nk === r.length - 2)) continue;
      if (!(line > aLo(n) - NODE_CLEAR && line < aHi(n) + NODE_CLEAR)) continue;
      if (it.c > f && rLo(n) >= f) hi = Math.min(hi, rLo(n) - NODE_CLEAR);
      if (it.c < f && rHi(n) <= f) lo = Math.max(lo, rHi(n) + NODE_CLEAR);
    }
  }
  // the stretch itself
  for (const n of env.nodes) {
    if (it.port === n) continue;
    if (it.hi > aLo(n) - NODE_CLEAR && it.lo < aHi(n) + NODE_CLEAR) forbid.push([rLo(n) - NODE_CLEAR, rHi(n) + NODE_CLEAR]);
  }
  for (const b of env.blocked) if (it.hi > aLo(b) && it.lo < aHi(b)) forbid.push([rLo(b), rHi(b)]);
  for (const g of env.groups)
    if (it.hi > aLo(g) && it.lo < aHi(g)) {
      forbid.push([rLo(g) - BORDER_CLEAR, rLo(g) + BORDER_CLEAR]);
      forbid.push([rHi(g) - BORDER_CLEAR, rHi(g) + BORDER_CLEAR]);
    }
  for (const o of others) {
    if (o.horizontal !== H || o.ri === it.ri || !near(it, o)) continue;
    const s = sepFor(it, o);
    if (s > 0) forbid.push([o.c - s, o.c + s]);
  }
  // integer closed intervals
  let a = Math.ceil(lo),
    bnd = Math.floor(hi);
  if (a > bnd) return [];
  const closed = forbid
    .map(([x, y]) => [Math.floor(x) + 1, Math.ceil(y) - 1] as [number, number])
    .filter(([x, y]) => x <= y && y >= a && x <= bnd)
    .sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  for (const [x, y] of closed) {
    if (x > a) out.push([a, Math.min(x - 1, bnd)]);
    a = Math.max(a, y + 1);
    if (a > bnd) break;
  }
  if (a <= bnd) out.push([a, bnd]);
  return out;
}

/** Moves the items to the given tracks on copies of their routes and checks the result exactly. */
function applyTracks(
  items: Seg[],
  tracks: number[],
  others: Seg[],
  recs: RouteRec[],
  env: Env,
  sepFor: (a: Seg, b: Seg) => number,
): Map<number, Pt[]> | undefined {
  const copy = new Map<number, Pt[]>();
  items.forEach((it, i) => {
    const r = copy.get(it.ri) ?? recs[it.ri].pts.map((p) => ({ ...p }));
    copy.set(it.ri, r);
    for (const p of [r[it.k], r[it.k + 1]]) {
      if (it.horizontal) p.y = tracks[i];
      else p.x = tracks[i];
    }
  });
  // items of different edges keep their separation from each other
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i],
        b = items[j];
      if (a.ri === b.ri || a.horizontal !== b.horizontal || !near(a, b)) continue;
      if (Math.abs(tracks[i] - tracks[j]) < sepFor(a, b) - 1e-6) return undefined;
    }
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const r = copy.get(it.ri)!;
    const o = recs[it.ri].pts;
    const ends = [recs[it.ri].fromBox, recs[it.ri].toBox];
    for (let k = Math.max(0, it.k - 1); k <= Math.min(r.length - 2, it.k + 1); k++) {
      const a = r[k],
        b = r[k + 1];
      if (k !== it.k) {
        const was = o[k + 1].x - o[k].x + o[k + 1].y - o[k].y;
        const now = b.x - a.x + b.y - a.y;
        const min = k === 0 || k === r.length - 2 ? 10 : 4;
        if (Math.sign(was) !== Math.sign(now) || Math.abs(now) < min) return undefined;
      }
      if (segBlocked(a, b, env, ends)) return undefined;
    }
    // endpoints stay on their node's side
    const onSide = (p: Pt, n: Rect) =>
      it.horizontal ? p.y >= n.y + PORT_INSET && p.y <= n.y + n.h - PORT_INSET : p.x >= n.x + PORT_INSET && p.x <= n.x + n.w - PORT_INSET;
    if (it.k === 0 && !onSide(r[0], ends[0])) return undefined;
    if (it.k === r.length - 2 && !onSide(r[r.length - 1], ends[1])) return undefined;
    const me = { ...it, c: tracks[i] };
    for (const ot of others) {
      if (ot.ri === it.ri || ot.horizontal !== it.horizontal || !near(me, ot)) continue;
      if (Math.abs(me.c - ot.c) < sepFor(me, ot) - 1e-6) return undefined;
    }
  }
  return copy;
}

/** A segment may touch its own end nodes only on their border; it keeps clear of every other box. */
function segBlocked(a: Pt, b: Pt, env: Env, ends: Rect[]): boolean {
  const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  const hits = (r: Rect, pad: number) =>
    box.x < r.x + r.w + pad && r.x - pad < box.x + box.w && box.y < r.y + r.h + pad && r.y - pad < box.y + box.h;
  for (const n of env.nodes) {
    if (ends.includes(n)) {
      // An edge may touch its own node only at the port point (a perpendicular stub); any length inside the
      // node or along its outline is blocked.
      const ox = Math.min(box.x + box.w, n.x + n.w) - Math.max(box.x, n.x);
      const oy = Math.min(box.y + box.h, n.y + n.h) - Math.max(box.y, n.y);
      if (ox >= 0 && oy >= 0 && ox + oy > 0) return true;
    } else if (hits(n, NODE_CLEAR)) return true;
  }
  if (env.blocked.some((r) => hits(r, 0))) return true;
  return env.groups.some((g) => alongBorder(a.x, a.y, b.x, b.y, g, BORDER_CLEAR));
}

/**
 * Removes jogs: where an edge steps from one line to a parallel one, one of the two parallel stretches is moved
 * onto the other's line so the step disappears (an edge that goes out and comes back is shortened too). A move
 * is kept only if every changed stretch stays clear of nodes, titles, group borders and the canvas edge, the
 * endpoints stay on their node sides with room for the arrowhead, and no changed stretch comes closer to
 * another edge than `sepFor`.
 */
function straighten(recs: RouteRec[], env: Env, sepFor: (a: Seg, b: Seg) => number): void {
  const segsBy = recs.map((rec, ri) => routeSegs(rec, ri, rec.pts));
  // stretches bucketed by orientation and line position, kept up to date as routes change
  const index = new Map<number, Seg[]>();
  const key = (horizontal: boolean, b: number) => (horizontal ? 1 : -1) * (b * 2 + 1e6);
  const add = (sg: Seg) => {
    const k = key(sg.horizontal, Math.floor(sg.c / BUCKET));
    const list = index.get(k);
    if (list) list.push(sg);
    else index.set(k, [sg]);
  };
  const remove = (sg: Seg) => {
    const k = key(sg.horizontal, Math.floor(sg.c / BUCKET));
    const list = index.get(k)!;
    list.splice(list.indexOf(sg), 1);
  };
  segsBy.forEach((list) => list.forEach(add));
  const onSide = (p: Pt, n: Rect, horizontal: boolean) =>
    horizontal ? p.y >= n.y + PORT_INSET && p.y <= n.y + n.h - PORT_INSET : p.x >= n.x + PORT_INSET && p.x <= n.x + n.w - PORT_INSET;
  const inCanvas = (p: Pt) => p.x >= CANVAS_CLEAR && p.y >= CANVAS_CLEAR && p.x <= env.width - CANVAS_CLEAR && p.y <= env.height - CANVAS_CLEAR;
  for (let ri = 0; ri < recs.length; ri++) {
    const rec = recs[ri];
    const ends = [rec.fromBox, rec.toBox];
    for (let guard = 0; guard < 32; guard++) {
      const r = rec.pts;
      let applied = false;
      for (let k = 0; k + 2 <= r.length - 2 && !applied; k++) {
        const horizontal = r[k].y === r[k + 1].y;
        const c1 = horizontal ? r[k].y : r[k].x,
          c2 = horizontal ? r[k + 2].y : r[k + 2].x;
        if (c1 === c2) continue;
        // move stretch k+2 onto stretch k's line, or stretch k onto stretch k+2's line
        for (const [moveK, to] of [
          [k + 2, c1],
          [k, c2],
        ] as const) {
          const cand = r.map((p) => ({ ...p }));
          for (const p of [cand[moveK], cand[moveK + 1]]) {
            if (horizontal) p.y = to;
            else p.x = to;
          }
          if (moveK === 0 && !onSide(cand[0], ends[0], horizontal)) continue;
          if (moveK + 1 === cand.length - 1 && !onSide(cand[cand.length - 1], ends[1], horizontal)) continue;
          const next = simplify(cand);
          if (next.length < 2) continue;
          // arrowhead room at both ends, all inside the canvas, nothing blocked
          const first = Math.abs(next[1].x - next[0].x) + Math.abs(next[1].y - next[0].y);
          const n = next.length;
          const last = Math.abs(next[n - 1].x - next[n - 2].x) + Math.abs(next[n - 1].y - next[n - 2].y);
          if (first < 10 || last < 10) continue;
          if (!next.every(inCanvas)) continue;
          let ok = true;
          for (let j = 0; j + 1 < n && ok; j++) if (segBlocked(next[j], next[j + 1], env, ends)) ok = false;
          if (!ok) continue;
          // no new closeness to other edges
          const mine = routeSegs(rec, ri, next);
          const old = segsBy[ri];
          const same = (a: Seg) => old.some((o) => o.horizontal === a.horizontal && o.c === a.c && o.lo === a.lo && o.hi === a.hi);
          for (const m of mine) {
            if (same(m)) continue;
            // a straightened line keeps a full lane's distance from group borders, not just the minimum
            const [ax, ay, bx, by] = m.horizontal ? [m.lo, m.c, m.hi, m.c] : [m.c, m.lo, m.c, m.hi];
            if (env.groups.some((g) => alongBorder(ax, ay, bx, by, g, STRAIGHT_BORDER_CLEAR))) {
              ok = false;
              break;
            }
            for (let b = Math.floor((m.c - PORT_SEP) / BUCKET); b <= Math.floor((m.c + PORT_SEP) / BUCKET) && ok; b++)
              for (const o of index.get(key(m.horizontal, b)) ?? []) {
                if (o.ri === ri || !near(m, o)) continue;
                if (Math.abs(m.c - o.c) < sepFor(m, o) - 1e-6) {
                  ok = false;
                  break;
                }
              }
            if (!ok) break;
          }
          if (!ok) continue;
          rec.pts = next;
          segsBy[ri].forEach(remove);
          segsBy[ri] = mine;
          mine.forEach(add);
          applied = true;
          break;
        }
      }
      if (!applied) break;
    }
  }
}
