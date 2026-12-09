import type { Diagram, DiagramEdge, Provider } from "./schema.js";
import type { Box, Layout } from "./layout.js";
import type { IconCatalog } from "./icons/catalog.js";

export interface RenderResult {
  svg: string;
  missingIcons: string[];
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
const ICON_SIZE = 56;
const NODE_FONT = 12;
const NODE_LINE_H = 14;
const MAX_LINES = 3;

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

const isWide = (cp: number) =>
  (cp >= 0x1100 && cp <= 0x115f) ||
  (cp >= 0x2e80 && cp <= 0xa4cf) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe30 && cp <= 0xfe6f) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x20000 && cp <= 0x3fffd);

function charWidth(ch: string, size: number): number {
  if (isWide(ch.codePointAt(0)!)) return size;
  if (ch === " ") return size * 0.3;
  if (/[iljtfI.,:;'|!]/.test(ch)) return size * 0.32;
  if (/[A-Z0-9mwMW]/.test(ch)) return size * 0.68;
  return size * 0.56;
}

function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) w += charWidth(ch, size);
  return w;
}

function ellipsize(s: string, size: number, maxW: number): string {
  if (textWidth(s, size) <= maxW) return s;
  const chars = [...s];
  while (chars.length > 0 && textWidth(chars.join("") + "…", size) > maxW) chars.pop();
  return chars.join("").trimEnd() + "…";
}

/** Wraps by measured width; at most maxLines lines, the last one ellipsised when text is cut. */
function wrapText(text: string, size: number, maxW: number, maxLines: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = cur ? cur + " " + word : word;
    if (textWidth(candidate, size) <= maxW) {
      cur = candidate;
      continue;
    }
    if (cur) lines.push(cur);
    // A word that is too long on its own is broken by character.
    let piece = "";
    for (const ch of word) {
      if (piece && textWidth(piece + ch, size) > maxW) {
        lines.push(piece);
        piece = "";
      }
      piece += ch;
    }
    cur = piece;
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = ellipsize(lines.slice(maxLines - 1).join(" "), size, maxLines === 0 ? 0 : maxW);
  return kept;
}

// ---------------------------------------------------------------------------
// Icon embedding with id / class namespacing

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const qv = (m: RegExpMatchArray | null, i = 1) => (m ? (m[i] ?? m[i + 1]) : undefined);

/**
 * Returns a nested <svg> for the icon with every id and class prefixed by `prefix` (and all references to
 * them rewritten), so that several vendor icons can share one document. Artwork is otherwise untouched.
 */
export function embedIcon(raw: string, prefix: string, x: number, y: number, size: number): string {
  const open = raw.match(/<svg\b[^>]*>/i);
  const closeIdx = raw.toLowerCase().lastIndexOf("</svg>");
  if (!open || closeIdx < 0) return "";
  const rootTag = open[0];
  let inner = raw.slice((open.index ?? 0) + rootTag.length, closeIdx);
  inner = inner.replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[\s\S]*?>/gi, "");
  // Vendor markup must not carry the renderer's own hooks (data-node & co) nor unquoted / odd-case id and class
  // attributes that would slip past the namespacing below.
  inner = inner
    .replace(/(?<=[\s/"'])data-(?:node|group|edge|note|badge|legend)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/gi, "")
    .replace(/(\s)(class|id)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>=`][^\s>]*))/gi, (_m, ws, name, eq, a, b, c) => {
      const v = a ?? b ?? c ?? "";
      return `${ws}${name.toLowerCase()}${eq}"${v.replace(/"/g, "&quot;")}"`;
    });

  const attr = (name: string) => qv(rootTag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
  // Namespace prefixes declared on the icon root (xlink, sketch, ...) must stay declared on the nested svg.
  const xmlns = [...rootTag.matchAll(/(\sxmlns:[\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .map((m) => `${m[1]}="${esc(m[2] ?? m[3])}"`)
    .join("");

  let viewBox = attr("viewBox");
  if (!viewBox) {
    const w = parseFloat(attr("width") ?? "");
    const h = parseFloat(attr("height") ?? "");
    viewBox = `0 0 ${w > 0 ? w : 64} ${h > 0 ? h : 64}`;
  }

  const ids = new Set<string>();
  for (const m of inner.matchAll(/\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) ids.add(m[1] ?? m[2]);
  const classes = new Set<string>();
  for (const m of inner.matchAll(/\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    for (const c of (m[1] ?? m[2]).split(/\s+/).filter(Boolean)) classes.add(c);
  }

  inner = inner.replace(/(\sid\s*=\s*)(?:"([^"]*)"|'([^']*)')/g, (_m, p, a, b) => `${p}"${prefix}${a ?? b}"`);
  inner = inner.replace(
    /(\sclass\s*=\s*)(?:"([^"]*)"|'([^']*)')/g,
    (_m, p, a, b) =>
      `${p}"${(a ?? b)
        .split(/\s+/)
        .filter(Boolean)
        .map((c: string) => prefix + c)
        .join(" ")}"`,
  );
  inner = inner.replace(/url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g, (m, q, id) =>
    ids.has(id) ? `url(${q}#${prefix}${id}${q})` : m,
  );
  inner = inner.replace(/(\b(?:xlink:)?href\s*=\s*)(?:"#([^"]*)"|'#([^']*)')/g, (m, p, a, b) => {
    const id = a ?? b;
    return ids.has(id) ? `${p}"#${prefix}${id}"` : m;
  });
  inner = inner.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, o, css: string, c) => {
    let out = css;
    for (const cls of classes) out = out.replace(new RegExp(`\\.${escRe(cls)}(?![\\w-])`, "g"), `.${prefix}${cls}`);
    for (const id of ids) out = out.replace(new RegExp(`#${escRe(id)}(?![\\w-])`, "g"), `#${prefix}${id}`);
    return o + out + c;
  });

  // Carry presentation attributes (fill, stroke, style, class, ...) of the icon root onto the nested svg.
  const SKIP = new Set(["x", "y", "width", "height", "viewBox", "preserveAspectRatio", "version", "id", "xmlns", "overflow"]);
  let carried = "";
  for (const m of rootTag.matchAll(/\s([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const name = m[1];
    if (SKIP.has(name) || name.startsWith("xmlns:") || /^data-(?:node|group|edge|note|badge|legend)$/i.test(name)) continue;
    let v: string = m[2] ?? m[3];
    if (name === "class") {
      v = v
        .split(/\s+/)
        .filter(Boolean)
        .map((c) => prefix + c)
        .join(" ");
    }
    v = v.replace(/url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g, (u, q, id) => (ids.has(id) ? `url(${q}#${prefix}${id}${q})` : u));
    carried += ` ${name}="${v.replace(/"/g, "&quot;")}"`;
  }

  return (
    `<svg x="${num(x)}" y="${num(y)}" width="${size}" height="${size}" viewBox="${esc(viewBox)}"` +
    ` preserveAspectRatio="xMidYMid meet" overflow="hidden"${carried}${xmlns}>${inner}</svg>`
  );
}

// ---------------------------------------------------------------------------
// Rendering

const num = (n: number) => String(Math.round(n * 100) / 100);

function polylineMidpoint(pts: { x: number; y: number }[]): { x: number; y: number } {
  const len = (i: number) => Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += len(i);
  let remain = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const seg = len(i);
    if (remain <= seg && seg > 0) {
      const t = remain / seg;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
    }
    remain -= seg;
  }
  return pts[pts.length - 1];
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
        `<text x="${num(b.x + 10)}" y="${num(b.y + 18)}" font-size="12" font-weight="600" fill="${SLATE}">${esc(ellipsize(g.label, 12, b.w - 20))}</text>` +
        `</g>`,
    );
  }

  const edgeSvg = (e: DiagramEdge): string => {
    const pts = layout.edges[e.id];
    if (!pts || pts.length < 2) return "";
    const dpath = pts.map((p, i) => `${i ? "L" : "M"}${num(p.x)} ${num(p.y)}`).join(" ");
    let s =
      `<g data-edge="${esc(e.id)}"><path d="${dpath}" fill="none" stroke="${SLATE_LIGHT}" stroke-width="1.5"` +
      (e.style === "dashed" ? ` stroke-dasharray="6 4"` : "") +
      ` marker-end="url(#ca-arrow)"/>`;
    if (e.label) {
      const m = polylineMidpoint(pts);
      const lines = wrapText(e.label, 11, 140, 2);
      const y0 = m.y + 4 - ((lines.length - 1) * 13) / 2;
      s += textLines(
        lines,
        m.x,
        y0,
        11,
        13,
        SLATE,
        ` stroke="#ffffff" stroke-width="4" stroke-linejoin="round" paint-order="stroke"`,
      );
    }
    return s + `</g>`;
  };
  for (const e of d.edges) parts.push(edgeSvg(e));

  for (const n of d.nodes) {
    const b: Box | undefined = layout.nodes[n.id];
    if (!b) continue;
    const entry = catalog.resolve(n.icon);
    const ix = b.x + (b.w - ICON_SIZE) / 2;
    const iy = b.y + 8;
    let icon = "";
    if (entry && catalog.has(entry.id)) icon = embedIcon(catalog.svg(entry.id), `i${iconIndex++}-`, ix, iy, ICON_SIZE);
    if (!icon) {
      if (!missing.includes(n.icon)) missing.push(n.icon);
      icon =
        `<rect x="${num(ix)}" y="${num(iy)}" width="${ICON_SIZE}" height="${ICON_SIZE}" rx="10" fill="#e2e8f0" stroke="#94a3b8" stroke-width="1.5"/>` +
        `<rect x="${num(ix + 16)}" y="${num(iy + 16)}" width="24" height="24" rx="4" fill="none" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    }
    const lines = wrapText(n.label, NODE_FONT, b.w - 8, MAX_LINES);
    let s =
      `<g data-node="${esc(n.id)}">` +
      icon +
      textLines(lines, b.x + b.w / 2, iy + ICON_SIZE + 16, NODE_FONT, NODE_LINE_H, SLATE);
    if (opts.showNumbers && layout.numbering[n.id] !== undefined) {
      const bx = b.x + 10;
      const by = b.y + 10;
      s +=
        `<circle data-badge="true" cx="${num(bx)}" cy="${num(by)}" r="10" fill="${SLATE}"/>` +
        `<text x="${num(bx)}" y="${num(by + 4)}" text-anchor="middle" font-size="11" font-weight="600" fill="#ffffff">${layout.numbering[n.id]}</text>`;
    }
    parts.push(s + `</g>`);
  }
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
    `<defs><marker id="ca-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">` +
    `<path d="M0 0L10 5L0 10z" fill="${SLATE_LIGHT}"/></marker></defs>` +
    `<rect width="${num(width)}" height="${num(height)}" fill="#ffffff"/>` +
    parts.join("") +
    `</svg>`;
  return { svg, missingIcons: missing };
}
