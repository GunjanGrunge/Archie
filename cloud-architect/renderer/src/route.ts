// Orthogonal edge router used after the nested layout: routes every edge on a sparse grid around node
// boxes and group labels, crossing group borders only where needed, then spreads edges that share a line.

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
  /** Group boxes: crossing their border costs a little, so routes do not weave in and out. */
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
const SHARE = 1.5; // extra cost factor for running on a line another edge already uses
const CROSS = 24; // cost of crossing another edge
const SIDE_PORT = 16; // extra cost for leaving or entering through the top or bottom of a node
const SPREAD = 6; // distance between edges that share a line after nudging
const SPREAD_MAX = 9; // furthest a shared line is moved, so it stays clear of group borders (GROUP_LANE away)
const PORT_SPREAD = 14; // distance between edges that end on the same side of a node, so arrowheads stay apart

const BORDER_CLEAR = 5; // no route runs closer than this to a parallel group border

/** True when segment a-b runs parallel to and within `clear` of one of r's sides, overlapping it. */
function alongBorder(ax: number, ay: number, bx: number, by: number, r: Rect, clear: number): boolean {
  if (ay === by) {
    const overlaps = Math.max(ax, bx) > r.x && Math.min(ax, bx) < r.x + r.w;
    return overlaps && (Math.abs(ay - r.y) < clear || Math.abs(ay - (r.y + r.h)) < clear);
  }
  const overlaps = Math.max(ay, by) > r.y && Math.min(ay, by) < r.y + r.h;
  return overlaps && (Math.abs(ax - r.x) < clear || Math.abs(ax - (r.x + r.w)) < clear);
}

const MIN_LINE_GAP = 5; // closest two parallel grid lines may be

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
  const r = (v: number) => Math.round(v * 2) / 2;
  const must = new Set(keep.map(r));
  const all = [...new Set([...values, ...keep].map(r))].filter((v) => v >= lo && v <= hi).sort((a, b) => a - b);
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

/** Routes every edge; the result maps edge id to absolute polyline points (first on the source border, last on the target border). */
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
  const through = [new Uint8Array(NP), new Uint8Array(NP)]; // point is passed by an edge running along axis 0 (x) / 1 (y)

  const portsOf = (k: number) => {
    const b = nodeList[k];
    // [x, y, outward direction, extra cost]
    return [
      [b.x + b.w, b.y + portY, 0, 0],
      [b.x, b.y + portY, 1, 0],
      [b.x + b.w / 2, b.y + b.h, 2, SIDE_PORT],
      [b.x + b.w / 2, b.y, 3, SIDE_PORT],
    ].map(([x, y, dir, extra]) => ({ p: xIndex.get(Math.round(x * 2) / 2)! + yIndex.get(Math.round(y * 2) / 2)! * NX, dir, extra }));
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

  for (const { e } of order) {
    const s = nodeIndex.get(e.from)!,
      t = nodeIndex.get(e.to)!;
    let pts: Pt[] | undefined;
    if (s !== t) pts = search(s, t);
    if (!pts) pts = fallback(nodeList[s], nodeList[t]);
    routes[e.id] = pts;
  }

  function search(s: number, t: number): Pt[] | undefined {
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
    for (const q of portsOf(s)) {
      const st = q.p * 4 + q.dir;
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
        const i = p % NX,
          j = (p - i) / NX;
        const ni = i + DX[nd],
          nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue;
        const [axis, link] = linkOf(p, nd);
        if (!usable(owner[axis][link])) continue;
        const q = ni + nj * NX;
        const len = axis === 0 ? xs[ni] - xs[i] : ys[nj] - ys[j];
        let cost = Math.abs(len) * (1 + SHARE * Math.min(usage[axis][link], 3)) + GROUP_CROSS * crossings[axis][link];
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
    for (let k = 0; k < states.length; k++) {
      const p = states[k] >> 2;
      pts.push({ x: xs[p % NX], y: ys[Math.floor(p / NX)] });
      if (k > 0) {
        const d = states[k] & 3;
        const [axis, link] = linkOf(p, OPP[d]);
        usage[axis][link]++;
        through[axis][p] = 1;
        through[axis][states[k - 1] >> 2] = 1;
      }
    }
    return simplify(pts);
  }

  spread(
    order.map(({ e }) => ({ pts: routes[e.id], ends: [nodes[e.from], nodes[e.to]] })),
    groups,
    nodeList,
  );
  return routes;
}

/** Straight three-segment route used only when no grid path exists. */
function fallback(a: Rect, b: Rect): Pt[] {
  const start = { x: a.x + a.w, y: a.y + a.h / 2 };
  if (a === b) {
    const r = start.x + 24;
    return [start, { x: r, y: start.y }, { x: r, y: a.y - 16 }, { x: a.x + a.w / 2, y: a.y - 16 }, { x: a.x + a.w / 2, y: a.y }];
  }
  const end = { x: b.x, y: b.y + b.h / 2 };
  const mx = (start.x + end.x) / 2;
  return simplify([start, { x: mx, y: start.y }, { x: mx, y: end.y }, end]);
}

/**
 * Edges that run on the same line over an overlapping stretch are moved apart by SPREAD pixels, ordered by
 * where they come from and go to, so that each line stays traceable.
 */
function spread(routeList: { pts: Pt[]; ends: Rect[] }[], groups: Rect[], nodeBoxes: Rect[]): void {
  const routes = routeList.map((r) => r.pts);
  const endsOf = new Map(routeList.map((r) => [r.pts, r.ends]));
  interface Seg {
    r: Pt[];
    k: number;
    horizontal: boolean;
    c: number;
    lo: number;
    hi: number;
    key: number;
  }
  const segs: Seg[] = [];
  routes.forEach((r, ri) => {
    for (let k = 0; k + 1 < r.length; k++) {
      const a = r[k],
        b = r[k + 1];
      const horizontal = a.y === b.y;
      const before = r[k - 1] ?? a,
        after = r[k + 2] ?? b;
      segs.push({
        r,
        k,
        horizontal,
        c: horizontal ? a.y : a.x,
        lo: horizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
        hi: horizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
        key: (horizontal ? before.y + after.y : before.x + after.x) + ri * 1e-6,
      });
    }
  });
  // Lines closer than SPREAD apart read as one line, so they are treated as the same line ("band").
  const lines: Seg[][] = [];
  for (const horizontal of [true, false]) {
    const list = segs.filter((s) => s.horizontal === horizontal).sort((a, b) => a.c - b.c);
    let band: Seg[] = [];
    for (const s of list) {
      if (band.length && s.c - band[0].c >= SPREAD) {
        lines.push(band);
        band = [];
      }
      band.push(s);
    }
    if (band.length) lines.push(band);
  }
  const moves: { s: Seg; off: number }[] = [];
  for (const list of lines) {
    list.sort((a, b) => a.lo - b.lo);
    let cluster: Seg[] = [];
    let end = -Infinity;
    const flush = () => {
      const edges = new Set(cluster.map((s) => s.r));
      if (edges.size > 1) {
        const byEdge = [...edges].map((r) => cluster.filter((s) => s.r === r));
        byEdge.sort((a, b) => a[0].key - b[0].key);
        const n = byEdge.length;
        const terminal = cluster.some((s) => s.k === 0 || s.k === s.r.length - 2);
        const step = terminal ? Math.min(PORT_SPREAD, 42 / (n - 1)) : Math.min(SPREAD, (2 * SPREAD_MAX) / (n - 1));
        const cs = [...new Set(cluster.map((s) => s.c))];
        const centre = cs.reduce((a, b) => a + b, 0) / cs.length;
        byEdge.forEach((ss, i) => {
          for (const s of ss) moves.push({ s, off: centre + (i - (n - 1) / 2) * step - s.c });
        });
      }
      cluster = [];
    };
    for (const s of list) {
      if (s.lo >= end) flush();
      cluster.push(s);
      end = Math.max(end, s.hi);
    }
    flush();
  }
  for (const { s, off } of moves) {
    const a = s.r[s.k],
      b = s.r[s.k + 1];
    const [na, nb] = s.horizontal ? [{ ...a, y: a.y + off }, { ...b, y: b.y + off }] : [{ ...a, x: a.x + off }, { ...b, x: b.x + off }];
    // A move that would put the line onto a group border is dropped (the line keeps its lane).
    if (groups.some((g) => alongBorder(na.x, na.y, nb.x, nb.y, g, 3))) continue;
    // ... and so is a move into a node the edge does not connect.
    const box = { x: Math.min(na.x, nb.x), y: Math.min(na.y, nb.y), w: Math.abs(na.x - nb.x), h: Math.abs(na.y - nb.y) };
    const ends = endsOf.get(s.r)!;
    if (nodeBoxes.some((n) => !ends.includes(n) && box.x <= n.x + n.w && n.x <= box.x + box.w && box.y <= n.y + n.h && n.y <= box.y + box.h)) continue;
    Object.assign(a, na);
    Object.assign(b, nb);
  }
}
