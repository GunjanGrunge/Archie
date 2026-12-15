import type { Diagram, DiagramEdge, Provider } from "./schema.js";
import {
  EDGE_LABEL_FONT,
  EDGE_LABEL_MAX_W,
  GROUP_FONT,
  groupLabelWidth,
  NODE_FONT,
  NODE_ICON as ICON_SIZE,
  NODE_ICON_TOP,
  NODE_W,
  NODE_LABEL_OFFSET,
  NODE_LINE_H,
  nodeLabelLines,
  type Box,
  type Layout,
} from "./layout.js";
import type { IconCatalog } from "./icons/catalog.js";
import { sanitizeIcon } from "./export/sanitize.js";
import { ellipsize, textWidth, wrapText } from "./text.js";

export interface RenderResult {
  svg: string;
  missingIcons: string[];
  /** Icon texts that are not exact catalog ids but were drawn through an alias (prefer exact ids). */
  aliasedIcons: string[];
  /** Where each edge label was placed (layout coordinates, before the title offset), by edge id. */
  edgeLabelBoxes: Record<string, { x: number; y: number; w: number; h: number }>;
}

const FONT = "Segoe UI, Helvetica, Arial, sans-serif";
const SLATE = "#334155";
const SLATE_LIGHT = "#64748b";
const GROUP_FILL = "#f1f5f9";
const PROVIDER_COLOR: Record<Provider, string> = {
  azure: "#0078D4",
  aws: "#FF9900",
  gcp: "#4285F4",
  onprem: "#6B7280",
  generic: "#6B7280",
};
const PROVIDER_NAME: Record<Provider, string> = {
  azure: "Azure",
  aws: "AWS",
  gcp: "Google Cloud",
  onprem: "On-premises",
  generic: "Generic",
};

const TITLE_H = 48;

// ---------------------------------------------------------------------------
// Text helpers

/** Removes characters that are not allowed in XML 1.0 and escapes markup characters. */
function esc(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// Icon embedding with id / class namespacing

/**
 * Returns a nested <svg> for the icon with every id and class prefixed by `prefix` (and all references to
 * them rewritten), so that several vendor icons can share one document. The icon is sanitised and namespaced
 * in isolation by the tokeniser in `sanitizeIcon`: only its own root element is used, the result is balanced,
 * and it can never close or alter renderer elements. Artwork is otherwise untouched.
 */
export function embedIcon(raw: string, prefix: string, x: number, y: number, size: number): string {
  const icon = sanitizeIcon(raw, prefix);
  if (!icon) return "";
  const get = (n: string) => icon.attrs.find((a) => a.name === n)?.value;

  let viewBox = get("viewBox");
  if (!viewBox) {
    const w = parseFloat(get("width") ?? "");
    const h = parseFloat(get("height") ?? "");
    viewBox = `0 0 ${w > 0 ? w : 64} ${h > 0 ? h : 64}`;
  }

  // Carry presentation attributes (fill, stroke, style, class, ...) of the icon root onto the nested svg.
  const SKIP = new Set(["x", "y", "width", "height", "viewBox", "preserveAspectRatio", "version", "id", "xmlns", "xmlns:xlink", "overflow"]);
  let carried = "";
  for (const a of icon.attrs) if (!SKIP.has(a.name)) carried += ` ${a.name}="${a.value}"`;
  // The xlink namespace must stay declared on the nested svg when the icon uses it.
  const xmlns = get("xmlns:xlink") !== undefined ? ` xmlns:xlink="${get("xmlns:xlink")}"` : "";

  return (
    `<svg x="${num(x)}" y="${num(y)}" width="${size}" height="${size}" viewBox="${viewBox}"` +
    ` preserveAspectRatio="xMidYMid meet" overflow="hidden"${carried}${xmlns}>${icon.inner}</svg>`
  );
}

// ---------------------------------------------------------------------------
// Rendering

const num = (n: number) => String(Math.round(n * 100) / 100);

type P = { x: number; y: number };
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
const EDGE_FONT = EDGE_LABEL_FONT;
const EDGE_LINE_H = 14;

/** Positions along a segment tried for a label (fraction of its length), nearest the middle first. */
const LABEL_POSITIONS = [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75, 0.2, 0.8, 0.15, 0.85, 0.1, 0.9, 0.05, 0.95];
const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
/** Clearance kept around a node's full box (icon and label text) when placing edge labels. */
const NODE_LABEL_PAD = 4;
const rectsOverlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function segmentHitsRect(a: P, b: P, r: Rect): boolean {
  if (a.x === b.x) return a.x > r.x && a.x < r.x + r.w && Math.max(a.y, b.y) > r.y && Math.min(a.y, b.y) < r.y + r.h;
  if (a.y === b.y) return a.y > r.y && a.y < r.y + r.h && Math.max(a.x, b.x) > r.x && Math.min(a.x, b.x) < r.x + r.w;
  return rectsOverlap({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }, r);
}

function pointToSegment(p: P, a: P, b: P): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Picks where each edge label goes: on one of its own segments, away from nodes, group titles, other labels,
 * other edges and its arrowhead, preferring long horizontal segments near the middle of the route.
 */
export function placeEdgeLabels(
  edges: { id: string; label: string; pts: P[] }[],
  obstacles: Rect[],
  softObstacles: Rect[],
  borders: Rect[] = [],
  canvas?: { width: number; height: number },
): Map<string, { lines: string[]; box: Rect }> {
  const placed = new Map<string, { lines: string[]; box: Rect }>();
  const segs = edges.flatMap((e) => e.pts.slice(1).map((p, i) => ({ id: e.id, a: e.pts[i], b: p })));
  // Group borders count as lines a label should not sit on.
  for (const g of borders) {
    const c = [
      { x: g.x, y: g.y },
      { x: g.x + g.w, y: g.y },
      { x: g.x + g.w, y: g.y + g.h },
      { x: g.x, y: g.y + g.h },
    ];
    c.forEach((p, i) => segs.push({ id: "", a: p, b: c[(i + 1) % 4] }));
  }
  const edgeSegs = segs.filter((s) => s.id !== "");
  for (const e of edges) {
    // The label may be wrapped narrower when the line between two nodes is short, as long as no text is cut.
    const baseLines = wrapText(e.label, EDGE_FONT, EDGE_LABEL_MAX_W, 2);
    const whole = (ls: string[]) => ls.join(" ");
    const variants = [baseLines];
    if (!baseLines.some((l) => l.endsWith("…"))) {
      for (const maxW of [96, 76, 60]) {
        const ls = wrapText(e.label, EDGE_FONT, maxW, 2);
        if (whole(ls) === whole(baseLines) && !variants.some((v) => whole(v) === whole(ls) && v.length === ls.length && v.every((x, i) => x === ls[i]))) variants.push(ls);
      }
    }
    const end = e.pts[e.pts.length - 1];
    const start = e.pts[0];
    let total = 0;
    const lens = e.pts.slice(1).map((p, i) => Math.hypot(p.x - e.pts[i].x, p.y - e.pts[i].y));
    for (const l of lens) total += l;
    let best: { score: number; box: Rect; lines: string[] } | undefined;
    let before = 0;
    for (const lines of variants) {
    const w = Math.max(...lines.map((l) => textWidth(l, EDGE_FONT))) + 8;
    const h = lines.length * EDGE_LINE_H + 2;
    before = 0;
    lens.forEach((len, i) => {
      const a = e.pts[i],
        b = e.pts[i + 1];
      const horizontal = a.y === b.y;
      // On the line, or right beside it (above or below a horizontal line, left or right of a vertical one): the
      // label always lies on or within LABEL_MAX_GAP of its OWN polyline, so it can never name another edge.
      // Overlapping an edge line or another label is accepted before the label is moved off its own edge.
      const gapH = [h / 2 + 3, h / 2 + 8];
      const gapV = [w / 2 + 4, w / 2 + 9];
      const beside = horizontal ? [0, ...gapH.flatMap((g) => [-g, g])] : [0, ...gapV.flatMap((g) => [-g, g])];
      for (const t of LABEL_POSITIONS)
      for (const off of beside) {
        const on = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        const c = horizontal ? { x: on.x, y: on.y + off } : { x: on.x + off, y: on.y };
        const box = { x: c.x - w / 2, y: c.y - h / 2, w, h };
        let score = 0;
        // the label's centre must stay clearly nearer to its own line than to any other edge's line
        const own = Math.min(...e.pts.slice(1).map((q, k) => pointToSegment(c, e.pts[k], q)));
        let other = Infinity;
        for (const sg of edgeSegs) if (sg.id !== e.id && sg.id !== "") other = Math.min(other, pointToSegment(c, sg.a, sg.b));
        if (other < own - 4) score += 3000 + (own - other);
        // a node (icon and text, plus padding) hides what is drawn over it: the more of the label is covered, the worse
        for (const o of obstacles) if (rectsOverlap(box, o)) score += 1000 + overlapArea(box, o);
        // a label must not stick out of the drawing (it would be cut off)
        if (canvas && (box.x < 2 || box.y < 2 || box.x + box.w > canvas.width - 2 || box.y + box.h > canvas.height - 2)) score += 5000;
        // a group title is covered text like a node or another label: avoid it before accepting an edge line
        for (const o of softObstacles) if (rectsOverlap(box, o)) score += 1000;
        for (const o of placed.values()) if (rectsOverlap(box, { x: o.box.x - 4, y: o.box.y - 2, w: o.box.w + 8, h: o.box.h + 4 })) score += 1000;
        // a label crossed by another line, or sitting on a group border, reads as belonging to that line
        for (const sg of segs) if (sg.id !== e.id && segmentHitsRect(sg.a, sg.b, box)) score += sg.id === "" ? 400 : 250;
        const clear = (p: P) => Math.max(Math.abs(p.x - c.x) - w / 2, Math.abs(p.y - c.y) - h / 2);
        if (clear(end) < 14) score += 500; // would sit on the arrowhead
        if (clear(start) < 6) score += 200;
        if (horizontal) score += Math.max(0, w + 28 - len) * 3;
        else score += 25 + Math.max(0, h + 28 - len) * 3;
        score += Math.abs(before + len * t - total / 2) * 0.05;
        if (off !== 0) score += 120 + (Math.abs(off) > (horizontal ? gapH[0] : gapV[0]) ? 30 : 0); // beside the line it is less clear which line it names
        score += (lines.length - baseLines.length) * 60; // a narrower, taller label only when it avoids a collision
        if (!best || score < best.score - 1e-9) best = { score, box, lines };
      }
      before += len;
    });
    }
    if (best) placed.set(e.id, { lines: best.lines, box: best.box });
  }
  return placed;
}

function textLines(
  lines: string[],
  cx: number,
  y0: number,
  size: number,
  lineH: number,
  fill: string,
  extra = "",
): string {
  const spans = lines.map((l, i) => `<tspan x="${num(cx)}" y="${num(y0 + i * lineH)}">${esc(l)}</tspan>`).join("");
  return `<text text-anchor="middle" font-size="${size}" fill="${fill}"${extra}>${spans}</text>`;
}

interface LegendItem {
  w: number;
  draw: (x: number, y: number) => string;
}

export function renderSvg(
  d: Diagram,
  layout: Layout,
  catalog: IconCatalog,
  opts: { showNumbers?: boolean } = {},
): RenderResult {
  const missing: string[] = [];
  const aliased: string[] = [];
  const parts: string[] = [];
  let iconIndex = 0;

  // Providers present: groups plus node icon providers.
  const providers = new Set<Provider>(d.groups.map((g) => g.provider));
  for (const n of d.nodes) {
    const e = catalog.resolve(n.icon);
    if (e) providers.add(e.provider);
  }
  const providerList = (Object.keys(PROVIDER_COLOR) as Provider[]).filter((p) => providers.has(p));

  const items: LegendItem[] = [];
  for (const p of providerList) {
    const label = PROVIDER_NAME[p];
    items.push({
      w: 22 + textWidth(label, 12) + 18,
      draw: (x, y) =>
        `<rect x="${x}" y="${y}" width="14" height="14" rx="3" fill="${GROUP_FILL}" stroke="${PROVIDER_COLOR[p]}" stroke-width="2"/>` +
        `<text x="${x + 20}" y="${y + 11}" font-size="12" fill="${SLATE}">${esc(label)}</text>`,
    });
  }
  for (const [style, label] of [
    ["solid", "Solid line: direct flow"],
    ["dashed", "Dashed line: optional or asynchronous flow"],
  ] as const) {
    items.push({
      w: 38 + textWidth(label, 12) + 18,
      draw: (x, y) =>
        `<line x1="${x}" y1="${y + 7}" x2="${x + 28}" y2="${y + 7}" stroke="${SLATE_LIGHT}" stroke-width="1.5"` +
        (style === "dashed" ? ` stroke-dasharray="6 4"` : "") +
        `/><text x="${x + 34}" y="${y + 11}" font-size="12" fill="${SLATE}">${esc(label)}</text>`,
    });
  }

  const width = Math.max(layout.width, 520, textWidth(d.title, 20) + 32);
  const rows: LegendItem[][] = [[]];
  let rowW = 16;
  for (const it of items) {
    if (rowW + it.w > width - 16 && rows[rows.length - 1].length) {
      rows.push([]);
      rowW = 16;
    }
    rows[rows.length - 1].push(it);
    rowW += it.w;
  }
  const legendTop = TITLE_H + layout.height + 16;
  const legendH = 16 + rows.length * 24;
  const height = legendTop + legendH + 16;

  parts.push(`<text x="16" y="32" font-size="20" font-weight="600" fill="${SLATE}">${esc(d.title)}</text>`);

  // Layout coordinates stay intact; content is shifted down by the title offset.
  parts.push(`<g transform="translate(0,${TITLE_H})">`);

  // Groups: outer (larger) first so inner ones draw on top.
  const area = (id: string) => layout.groups[id].w * layout.groups[id].h;
  const groupsSorted = d.groups.filter((g) => layout.groups[g.id]).sort((a, b) => area(b.id) - area(a.id));
  for (const g of groupsSorted) {
    const b = layout.groups[g.id];
    parts.push(
      `<g data-group="${esc(g.id)}">` +
        `<rect x="${num(b.x)}" y="${num(b.y)}" width="${num(b.w)}" height="${num(b.h)}" rx="8" fill="${GROUP_FILL}" stroke="${PROVIDER_COLOR[g.provider]}" stroke-width="2"/>` +
        `<text x="${num(b.x + 10)}" y="${num(b.y + 19)}" font-size="${GROUP_FONT}" font-weight="600" fill="${SLATE}">${esc(ellipsize(g.label, GROUP_FONT, b.w - 20, true))}</text>` +
        `</g>`,
    );
  }

  const nodeAreas = Object.values(layout.nodes).map((b) => ({ x: b.x - NODE_LABEL_PAD, y: b.y - NODE_LABEL_PAD, w: b.w + 2 * NODE_LABEL_PAD, h: b.h + 2 * NODE_LABEL_PAD }));
  const titleAreas = d.groups
    .filter((g) => layout.groups[g.id])
    .map((g) => ({ x: layout.groups[g.id].x, y: layout.groups[g.id].y, w: groupLabelWidth(g.label) + 20, h: 26 }));
  const labels = placeEdgeLabels(
    d.edges.filter((e) => e.label && (layout.edges[e.id]?.length ?? 0) >= 2).map((e) => ({ id: e.id, label: e.label!, pts: layout.edges[e.id] })),
    nodeAreas,
    titleAreas,
    Object.values(layout.groups),
    { width: layout.width, height: layout.height },
  );

  const edgeSvg = (e: DiagramEdge): string => {
    const pts = layout.edges[e.id];
    if (!pts || pts.length < 2) return "";
    const dpath = pts.map((p, i) => `${i ? "L" : "M"}${num(p.x)} ${num(p.y)}`).join(" ");
    let s =
      `<g data-edge="${esc(e.id)}"><path d="${dpath}" fill="none" stroke="${SLATE_LIGHT}" stroke-width="1.5"` +
      (e.style === "dashed" ? ` stroke-dasharray="6 4"` : "") +
      ` marker-end="url(#ca-arrow)"/>`;
    return s + `</g>`;
  };
  // Edge labels are drawn last, above groups, edge lines and nodes, so nothing can cover them.
  const labelSvg = (e: DiagramEdge): string => {
    const lab = labels.get(e.id);
    if (!lab) return "";
    const y0 = lab.box.y + 1 + EDGE_LINE_H / 2 + 4;
    return (
      `<g data-edge-label="${esc(e.id)}">` +
      textLines(
        lab.lines,
        lab.box.x + lab.box.w / 2,
        y0,
        EDGE_FONT,
        EDGE_LINE_H,
        SLATE,
        ` stroke="#ffffff" stroke-width="4" stroke-linejoin="round" paint-order="stroke"`,
      ) +
      `</g>`
    );
  };
  for (const e of d.edges) parts.push(edgeSvg(e));

  for (const n of d.nodes) {
    const b: Box | undefined = layout.nodes[n.id];
    if (!b) continue;
    const entry = catalog.resolve(n.icon);
    const ix = b.x + (b.w - ICON_SIZE) / 2;
    const iy = b.y + NODE_ICON_TOP;
    let icon = "";
    if (entry && n.icon !== entry.id && !aliased.includes(n.icon)) aliased.push(n.icon);
    if (entry && catalog.has(entry.id)) icon = embedIcon(catalog.svg(entry.id), `i${iconIndex++}-`, ix, iy, ICON_SIZE);
    if (!icon) {
      if (!missing.includes(n.icon)) missing.push(n.icon);
      icon =
        `<rect x="${num(ix)}" y="${num(iy)}" width="${ICON_SIZE}" height="${ICON_SIZE}" rx="10" fill="#e2e8f0" stroke="#94a3b8" stroke-width="1.5"/>` +
        `<rect x="${num(ix + 16)}" y="${num(iy + 16)}" width="24" height="24" rx="4" fill="none" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    }
    const lines = nodeLabelLines(n.label);
    let s =
      `<g data-node="${esc(n.id)}">` +
      icon +
      textLines(lines, b.x + b.w / 2, iy + ICON_SIZE + NODE_LABEL_OFFSET, NODE_FONT, NODE_LINE_H, SLATE);
    if (opts.showNumbers && layout.numbering[n.id] !== undefined) {
      const bx = b.x + 10;
      const by = b.y + 10;
      s +=
        `<circle data-badge="true" cx="${num(bx)}" cy="${num(by)}" r="10" fill="${SLATE}"/>` +
        `<text x="${num(bx)}" y="${num(by + 4)}" text-anchor="middle" font-size="11" font-weight="600" fill="#ffffff">${layout.numbering[n.id]}</text>`;
    }
    parts.push(s + `</g>`);
  }
  for (const e of d.edges) parts.push(labelSvg(e));
  parts.push(`</g>`);

  const lg = [
    `<g data-legend="true"><rect x="8" y="${legendTop}" width="${num(width - 16)}" height="${legendH}" rx="6" fill="#ffffff" stroke="#cbd5e1"/>`,
  ];
  rows.forEach((row, ri) => {
    let x = 16;
    for (const it of row) {
      lg.push(it.draw(Math.round(x * 100) / 100, legendTop + 14 + ri * 24));
      x += it.w;
    }
  });
  lg.push(`</g>`);
  parts.push(lg.join(""));

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}" height="${num(height)}" viewBox="0 0 ${num(width)} ${num(height)}" font-family="${FONT}">` +
    `<defs><marker id="ca-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">` +
    `<path d="M0 0L10 5L0 10z" fill="${SLATE_LIGHT}"/></marker></defs>` +
    `<rect width="${num(width)}" height="${num(height)}" fill="#ffffff"/>` +
    parts.join("") +
    `</svg>`;
  return {
    svg,
    missingIcons: missing,
    aliasedIcons: aliased,
    edgeLabelBoxes: Object.fromEntries([...labels].map(([id, l]) => [id, l.box])),
  };
}
