// Orthogonal edge router used after the nested layout: routes every edge on a sparse grid around node
// boxes and group titles, crossing group borders only where needed; then gives edges that share a corridor
// their own tracks at least MIN_SEP apart, rerouting an edge when its corridor is too narrow.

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
  /** Node boxes by id. Edges leave and enter on the box border. */
  nodes: Record<string, Rect>;
  /** Group boxes: crossing their border costs extra, so routes do not weave in and out. */
  groups: Rect[];
  /** Areas no edge may pass through (group titles). */
  blocked: Rect[];
  edges: { id: string; from: string; to: string }[];
  width: number;
  height: number;
  /** Distance from a node box's top to the y of its left and right ports (the icon centre). */
  portY: number;
}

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
const PORT_SEP = 14; // between two edges ending on the same side of one node, so arrowheads stay apart
const PORT_INSET = 6; // an edge meets a node side at least this far from the side's ends
const NODE_CLEAR = 3; // nudged lines keep this far from nodes they pass
const NUDGE_RANGE = 80; // furthest a group of tracks is shifted to find room
const REROUTE_ROUNDS = 6;
const SCAN = 40; // furthest one track is pushed past its ideal place to find room
const MAX_REROUTES = 20; // edges rerouted per round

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

const strictlyInside = (x: number, y: number, r: Rect, pad = 0) =>
  x > r.x - pad && x < r.x + r.w + pad && y > r.y - pad && y < r.y + r.h + pad;
const closedInside = (x: number, y: number, r: Rect) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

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

/** Lines within `d` of each line, per axis: index lists into the same coordinate array. */
function neighbours(vals: number[], d: number): number[][] {
  return vals.map((v, i) => {
    const out: number[] = [];
    for (let j = i - 1; j >= 0 && v - vals[j] < d; j--) out.push(j);
    for (let j = i + 1; j < vals.length && vals[j] - v < d; j++) out.push(j);
    return out;
  });
}

/**
 * Routes every edge; the result maps edge id to absolute polyline points. The first point lies on the source
 * node's border and the last on the target node's border, and the segment touching a node is perpendicular to
 * that side.
 */
export function routeEdges(input: RouteInput): Record<string, Pt[]> {
  const { nodes, groups, blocked, portY } = input;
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
  const xIndex = new Map(xs.map((v, i) => [v, i]));
  const yIndex = new Map(ys.map((v, i) => [v, i]));
  const nearX = neighbours(xs, MIN_SEP);
  const nearY = neighbours(ys, MIN_SEP);

  // Per link (point p to its +x or +y neighbour): -1 free, -2 never usable, k >= 0 usable only by edges of node k.
  const owner = [new Int32Array(NP).fill(-1), new Int32Array(NP).fill(-1)];
  const crossings = [new Uint8Array(NP), new Uint8Array(NP)];
  for (let j = 0; j < NY; j++) {
    for (let i = 0; i < NX; i++) {
      const p = i + j * NX;
      for (let axis = 0; axis < 2; axis++) {
        const i2 = axis === 0 ? i + 1 : i,
          j2 = axis === 0 ? j : j + 1;
        if (i2 >= NX || j2 >= NY) {
          owner[axis][p] = -2;
          continue;
        }
        const ax = xs[i],
          ay = ys[j],
          bx = xs[i2],
          by = ys[j2];
        const mx = (ax + bx) / 2,
          my = (ay + by) / 2;
        let o = -1;
        for (let k = 0; k < nodeList.length && o !== -2; k++) {
          const b = nodeList[k];
          if (closedInside(mx, my, b)) o = -2;
          else if (strictlyInside(mx, my, b, NODE_MARGIN)) o = o === -1 ? k : -2;
        }
        if (o !== -2 && blocked.some((r) => strictlyInside(mx, my, r))) o = -2;
        // Never run along a group border: the edge would vanish into the border line.
        if (o !== -2 && groups.some((g) => alongBorder(ax, ay, bx, by, g, BORDER_CLEAR))) o = -2;
        owner[axis][p] = o;
        let c = 0;
        for (const g of groups) if (strictlyInside(ax, ay, g) !== strictlyInside(bx, by, g)) c++;
        crossings[axis][p] = c;
      }
    }
  }

  const usage = [new Uint16Array(NP), new Uint16Array(NP)];
  const through = [new Uint16Array(NP), new Uint16Array(NP)]; // edges passing a point along axis 0 (x) / 1 (y)
  const usedBy = new Map<string, { axis: number; link: number; p: number; q: number }[]>();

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

  const dist = new Float64Array(NP * 4);
  const prev = new Int32Array(NP * 4);
  const routes: Record<string, Pt[]> = {};

  const order = input.edges
    .filter((e) => nodeIndex.has(e.from) && nodeIndex.has(e.to))
    .map((e) => {
      const a = nodes[e.from],
        b = nodes[e.to];
      return { e, len: Math.abs(a.x - b.x) + Math.abs(a.y - b.y) };
    })
    .sort((p, q) => p.len - q.len || (p.e.id < q.e.id ? -1 : 1));

  const route = (e: { id: string; from: string; to: string }, avoid?: Set<string>) => {
    const s = nodeIndex.get(e.from)!,
      t = nodeIndex.get(e.to)!;
    let pts: Pt[] | undefined;
    if (s !== t) pts = search(e.id, s, t, avoid);
    routes[e.id] = pts ?? fallback(nodeList[s], nodeList[t]);
  };
  for (const { e } of order) route(e);

  /** Cost factor for links near lines that other edges already use (same line or within MIN_SEP). */
  function crowding(axis: number, i: number, j: number): number {
    let n = 0;
    if (axis === 0) {
      n += usage[0][i + j * NX];
      for (const j2 of nearY[j]) n += usage[0][i + j2 * NX];
    } else {
      n += usage[1][i + j * NX];
      for (const i2 of nearX[i]) n += usage[1][i2 + j * NX];
    }
    return Math.min(n, 3);
  }

  function search(id: string, s: number, t: number, avoid?: Set<string>): Pt[] | undefined {
    dist.fill(Infinity);
    prev.fill(-1);
    const targets = portsOf(t);
    const goal = new Map(targets.map((q) => [q.p * 4 + OPP[q.dir], q.extra]));
    const tx = targets.map((q) => xs[q.p % NX]),
      ty = targets.map((q) => ys[Math.floor(q.p / NX)]);
    const h = (p: number) => {
      const x = xs[p % NX],
        y = ys[Math.floor(p / NX)];
      let m = Infinity;
      for (let i = 0; i < tx.length; i++) m = Math.min(m, Math.abs(x - tx[i]) + Math.abs(y - ty[i]));
      return m;
    };
    const heap = new Heap();
    const starts = new Set<number>();
    for (const q of portsOf(s)) {
      const st = q.p * 4 + q.dir;
      starts.add(st);
      dist[st] = q.extra;
      heap.push(q.extra + h(q.p), st);
    }
    const usable = (o: number) => o === -1 || o === s || o === t;
    let found = -1;
    while (heap.size) {
      const st = heap.pop();
      const p = st >> 2,
        d = st & 3;
      const g = dist[st];
      if (goal.has(st)) {
        found = st;
        break;
      }
      for (let nd = 0; nd < 4; nd++) {
        if (nd === OPP[d]) continue;
        // An edge leaves its node straight out of the port, never sideways along the node's border.
        if (nd !== d && starts.has(st)) continue;
        const i = p % NX,
          j = (p - i) / NX;
        const ni = i + DX[nd],
          nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue;
        const [axis, link] = linkOf(p, nd);
        if (!usable(owner[axis][link])) continue;
        const q = ni + nj * NX;
        const len = Math.abs(axis === 0 ? xs[ni] - xs[i] : ys[nj] - ys[j]);
        const li = axis === 0 ? Math.min(i, ni) : i,
          lj = axis === 0 ? j : Math.min(j, nj);
        let cost = len * (1 + SHARE * crowding(axis, li, lj)) + GROUP_CROSS * crossings[axis][link];
        if (avoid?.has(`${axis}:${link}`)) cost += len * 6 + 200;
        if (nd !== d) cost += BEND;
        if (through[1 - axis][q]) cost += CROSS;
        const ns = q * 4 + nd;
        const total = g + cost + (goal.get(ns) ?? 0);
        if (total < dist[ns]) {
          dist[ns] = total;
          prev[ns] = st;
          heap.push(total + h(q), ns);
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

  function release(id: string) {
    for (const u of usedBy.get(id) ?? []) {
      usage[u.axis][u.link]--;
      through[u.axis][u.p]--;
      through[u.axis][u.q]--;
    }
    usedBy.delete(id);
  }

  // Grid links within MIN_SEP of a route's segments: a rerouted edge stays out of that corridor.
  const linksNear = (pts: Pt[]) => {
    const out = new Set<string>();
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k],
        b = pts[k + 1];
      if (a.y === b.y) {
        const lo = Math.min(a.x, b.x),
          hi = Math.max(a.x, b.x);
        ys.forEach((y, j) => {
          if (Math.abs(y - a.y) >= MIN_SEP) return;
          for (let i = 0; i + 1 < NX; i++) if (xs[i + 1] > lo && xs[i] < hi) out.add(`0:${i + j * NX}`);
        });
      } else {
        const lo = Math.min(a.y, b.y),
          hi = Math.max(a.y, b.y);
        xs.forEach((x, i) => {
          if (Math.abs(x - a.x) >= MIN_SEP) return;
          for (let j = 0; j + 1 < NY; j++) if (ys[j + 1] > lo && ys[j] < hi) out.add(`1:${i + j * NX}`);
        });
      }
    }
    return out;
  };

  const edgeOrder = order.map(({ e }) => e);
  const nudgeAll = () =>
    nudge(
      edgeOrder.map((e) => ({ id: e.id, pts: routes[e.id], from: nodes[e.from], to: nodes[e.to] })),
      groups,
      nodeList,
      blocked,
    );
  // Give shared corridors separate tracks; when a corridor is too narrow, send one of its edges elsewhere.
  let before = Infinity;
  for (let round = 0; ; round++) {
    const stuck = nudgeAll();
    // stop when done, out of rounds, or no longer improving
    if (stuck.length === 0 || round === REROUTE_ROUNDS || stuck.length >= before) break;
    before = stuck.length;
    // (bounded, so that very dense diagrams still lay out in reasonable time)
    for (const [victim, others] of stuck.slice(0, MAX_REROUTES)) {
      const e = edgeOrder.find((x) => x.id === victim)!;
      const avoid = new Set<string>();
      for (const o of others) for (const l of linksNear(routes[o])) avoid.add(l);
      release(victim);
      route(e, avoid);
    }
  }
  return routes;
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

const overlapLen = (a: Seg, b: Seg) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);

/**
 * Nudging: parallel stretches of different edges closer than MIN_SEP (PORT_SEP for two edges ending on the
 * same side of a node) are given separate tracks. Each group of conflicting stretches is laid out in order
 * (by where the edges come from and go to) at that spacing around its old position, shifted as little as
 * possible so that no track touches a node, a group border, a group title or another edge's line, and no
 * neighbouring segment flips or cuts into a node. Endpoints only ever slide along their node's side.
 * Returns, for each group that found no room, one edge to reroute and the edges it conflicts with.
 */
function nudge(
  list: { id: string; pts: Pt[]; from: Rect; to: Rect }[],
  groups: Rect[],
  nodeBoxes: Rect[],
  blocked: Rect[],
): [string, string[]][] {
  const routes = list.map((r) => r.pts);
  const collect = (): Seg[] => {
    const segs: Seg[] = [];
    routes.forEach((r, ri) => {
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
          port: k === 0 ? list[ri].from : k === r.length - 2 ? list[ri].to : undefined,
        });
      }
    });
    return segs;
  };
  const sepOf = (a: Seg, b: Seg) => (a.port && a.port === b.port ? PORT_SEP : MIN_SEP);
  const conflict = (a: Seg, b: Seg) =>
    a.ri !== b.ri && a.horizontal === b.horizontal && Math.abs(a.c - b.c) < sepOf(a, b) - 1e-6 && overlapLen(a, b) > 1;

  const segBlocked = (a: Pt, b: Pt, near: { nodes: Rect[]; blocked: Rect[]; groups: Rect[] }): boolean => {
    const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
    const hits = (r: Rect, pad: number) =>
      box.x < r.x + r.w + pad && r.x - pad < box.x + box.w && box.y < r.y + r.h + pad && r.y - pad < box.y + box.h;
    if (near.nodes.some((n) => hits(n, NODE_CLEAR) && !touchesOnly(box, n))) return true;
    if (near.blocked.some((r) => hits(r, 0))) return true;
    return near.groups.some((g) => alongBorder(a.x, a.y, b.x, b.y, g, BORDER_CLEAR));
  };
  /** A segment that only meets node n on its border (an edge arriving at a port) is fine. */
  const touchesOnly = (box: Rect, n: Rect) => {
    const inner = { x: n.x + 0.5, y: n.y + 0.5, w: n.w - 1, h: n.h - 1 };
    const crosses = box.x < inner.x + inner.w && inner.x < box.x + box.w && box.y < inner.y + inner.h && inner.y < box.y + box.h;
    if (crosses) return false;
    // within the clearance zone but not inside: allowed only when the segment ends on n's border
    const onBorderX = box.w === 0 ? false : box.x === n.x + n.w || box.x + box.w === n.x;
    const onBorderY = box.h === 0 ? false : box.y === n.y + n.h || box.y + box.h === n.y;
    return onBorderX || onBorderY;
  };

  const keyOf = (sg: Seg) => `${sg.ri}:${sg.k}`;
  /** Lays the given stretches out on separate tracks if there is room anywhere within NUDGE_RANGE. */
  const solve = (items: Seg[], others: Seg[]): boolean => {
    items.sort((a, b) => a.key - b.key);
    // Track offsets: consecutive items of different edges at their separation, same edge on one track.
    const rel: number[] = [0];
    for (let i = 1; i < items.length; i++) rel.push(rel[i - 1] + (items[i].ri === items[i - 1].ri ? 0 : sepOf(items[i], items[i - 1])));
    const mid = items.reduce((s, it) => s + it.c, 0) / items.length;
    const half = rel[rel.length - 1] / 2;
    // Only things near the items can be touched by their moves: filter once.
    const reach = NUDGE_RANGE + SCAN + half + PORT_SEP;
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const it of items)
      for (const p of routes[it.ri].slice(Math.max(0, it.k - 1), it.k + 3)) {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
      }
    const area = { x: x0 - reach, y: y0 - reach, w: x1 - x0 + 2 * reach, h: y1 - y0 + 2 * reach };
    const inArea = (r: Rect) => r.x < area.x + area.w && area.x < r.x + r.w && r.y < area.y + area.h && area.y < r.y + r.h;
    const near = { nodes: nodeBoxes.filter(inArea), blocked: blocked.filter(inArea), groups: groups.filter(inArea) };
    const nearOthers = others.filter((o) =>
      o.horizontal
        ? o.c > area.y && o.c < area.y + area.h && o.hi > area.x && o.lo < area.x + area.w
        : o.c > area.x && o.c < area.x + area.w && o.hi > area.y && o.lo < area.y + area.h,
    );
    /** Moves the items to the given tracks on copies of their routes; undefined when that breaks a rule. */
    const tryTracks = (tracks: number[], only?: number): Map<number, Pt[]> | undefined => {
      const copy = new Map<number, Pt[]>();
      const which = only === undefined ? items.map((_, i) => i) : [only];
      for (const i of which) {
        const it = items[i];
        const t = tracks[i];
        const r = copy.get(it.ri) ?? routes[it.ri].map((p) => ({ ...p }));
        copy.set(it.ri, r);
        const a = r[it.k],
          b = r[it.k + 1];
        if (it.horizontal) {
          a.y = t;
          b.y = t;
        } else {
          a.x = t;
          b.x = t;
        }
      }
      for (const i of which) {
        const it = items[i];
        const r = copy.get(it.ri)!;
        const t = tracks[i];
        // Endpoints slide along their node's side only.
        if (it.port) {
          const n = it.port;
          const [lo, hi] = it.horizontal ? [n.y + PORT_INSET, n.y + n.h - PORT_INSET] : [n.x + PORT_INSET, n.x + n.w - PORT_INSET];
          if (t < lo || t > hi) return undefined;
        }
        for (let k = Math.max(0, it.k - 1); k <= Math.min(r.length - 2, it.k + 1); k++) {
          const a = r[k],
            b = r[k + 1];
          if (k !== it.k) {
            // a neighbouring segment keeps its direction and enough length (arrowhead room at a port)
            const o = routes[it.ri];
            const was = o[k + 1].x - o[k].x + o[k + 1].y - o[k].y;
            const now = b.x - a.x + b.y - a.y;
            const min = k === 0 || k === r.length - 2 ? 10 : 4;
            // (an inner jog may shrink to nothing: the two parallel stretches then join into one line)
            const collapses = now === 0 && min === 4;
            if (!collapses && (Math.sign(was) !== Math.sign(now) || Math.abs(now) < min)) return undefined;
          }
          if (segBlocked(a, b, near)) return undefined;
        }
        // no new conflict with stretches outside this group
        const me = { ...it, c: t };
        if (nearOthers.some((o) => o.ri !== it.ri && conflict(me, o))) return undefined;
      }
      return copy;
    };
    // Greedy: from a starting track, each item takes the first allowed track at or after its ideal one and at
    // least its separation past the previous item's; try starting tracks in order of distance from the middle.
    for (let d = 0; d <= NUDGE_RANGE; d++)
      for (const shift of d === 0 ? [0] : [d, -d]) {
        const base = Math.round(mid - half + shift);
        const tracks: number[] = [];
        let ok = true;
        for (let i = 0; i < items.length && ok; i++) {
          const ideal = base + rel[i];
          let t = i === 0 ? ideal : Math.max(ideal, tracks[i - 1] + (items[i].ri === items[i - 1].ri ? 0 : sepOf(items[i], items[i - 1])));
          if (i > 0 && items[i].ri === items[i - 1].ri) t = tracks[i - 1];
          tracks.push(t);
          while (!tryTracks(tracks, i)) {
            if (items[i].ri === items[i - 1]?.ri || t >= ideal + SCAN) {
              ok = false;
              break;
            }
            t += 1;
            tracks[i] = t;
          }
        }
        if (!ok) continue;
        const res = tryTracks(tracks);
        if (!res) continue;
        for (const [ri, pts] of res) routes[ri].forEach((p, i) => Object.assign(p, { x: pts[i].x, y: pts[i].y }));
        return true;
      }
    return false;
  };

  for (let pass = 0; pass < 6; pass++) {
    const segs = collect();
    // Connected groups of conflicting stretches.
    const parent = segs.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    let any = false;
    for (const horizontal of [true, false]) {
      const idx = segs.map((s, i) => [s, i] as const).filter(([s]) => s.horizontal === horizontal).sort((a, b) => a[0].c - b[0].c);
      for (let x = 0; x < idx.length; x++)
        for (let y = x + 1; y < idx.length && idx[y][0].c - idx[x][0].c < PORT_SEP; y++)
          if (conflict(idx[x][0], idx[y][0])) {
            parent[find(idx[x][1])] = find(idx[y][1]);
            any = true;
          }
    }
    if (!any) break;
    const comps = new Map<number, string[]>();
    segs.forEach((sg, i) => comps.set(find(i), [...(comps.get(find(i)) ?? []), keyOf(sg)]));
    let moved = false;
    for (const keys of comps.values()) {
      if (keys.length < 2) continue;
      const members = new Set(keys);
      let solved = false;
      let items: Seg[] = [];
      // When a group has no room, solve it together with the nearby stretches that hem it in.
      for (let grow = 0; grow < 3 && !solved; grow++) {
        const cur = collect();
        items = cur.filter((sg) => members.has(keyOf(sg)));
        if (!items.some((x) => items.some((y) => conflict(x, y)))) {
          solved = true; // an earlier group's move already separated these
          break;
        }
        const others = cur.filter((sg) => !members.has(keyOf(sg)));
        if (solve(items, others)) {
          solved = true;
          moved = true;
          break;
        }
        const reach = (grow + 2) * MIN_SEP;
        const add = others.filter((o) => items.some((it) => it.horizontal === o.horizontal && it.ri !== o.ri && Math.abs(it.c - o.c) < reach && overlapLen(it, o) > 1));
        if (!add.length) break;
        for (const o of add) members.add(keyOf(o));
      }
    }
    if (!moved) break;
  }
  for (const r of routes) {
    const s = simplify(r);
    r.length = 0;
    r.push(...s);
  }
  // Every pair that still conflicts: the edge routed later is sent through another corridor.
  const final = collect();
  const stuck = new Map<string, Set<string>>();
  for (let x = 0; x < final.length; x++)
    for (let y = x + 1; y < final.length; y++) {
      if (!conflict(final[x], final[y])) continue;
      const [late, early] = final[x].ri > final[y].ri ? [final[x].ri, final[y].ri] : [final[y].ri, final[x].ri];
      const set = stuck.get(list[late].id) ?? new Set<string>();
      set.add(list[early].id);
      stuck.set(list[late].id, set);
    }
  return [...stuck.entries()].map(([id, o]) => [id, [...o]]);
}
