/**
 * Allow-list SVG sanitiser: a single-pass, character-level tokeniser (no regex tag matching).
 *
 * Only elements and attributes on the allow-lists below are ever emitted; everything else is dropped
 * or turned into inert text. Every `<` that is not the start of an emitted tag is written as `&lt;`,
 * all attribute values are decoded and re-encoded in double quotes, and CSS is inspected after
 * entity and CSS-escape decoding.
 */

const ELEMENTS = [
  "svg", "g", "defs", "symbol", "use", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "title", "desc", "linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern",
  "filter", "marker", "style",
  "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feConvolveMatrix", "feDiffuseLighting",
  "feDisplacementMap", "feDistantLight", "feDropShadow", "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR",
  "feGaussianBlur", "feMerge", "feMergeNode", "feMorphology", "feOffset", "fePointLight", "feSpecularLighting",
  "feSpotLight", "feTile", "feTurbulence",
];
const ELEMENT_MAP = new Map(ELEMENTS.map((e) => [e.toLowerCase(), e]));

/** Elements whose content (up to the matching end tag) is dropped along with the tag. */
const RAW_DROP = new Set([
  "script", "foreignobject", "iframe", "object", "embed", "noscript", "template", "textarea", "xmp",
  "noembed", "noframes", "plaintext", "math", "metadata", "audio", "video", "canvas", "applet", "frameset",
  "select", "set", "animate", "animatetransform", "animatemotion",
]);

const ATTRS = [
  "class", "id", "style", "transform", "d", "points", "x", "y", "width", "height", "cx", "cy", "r", "rx", "ry",
  "x1", "x2", "y1", "y2", "dx", "dy", "viewBox", "preserveAspectRatio", "opacity", "offset", "gradientUnits",
  "gradientTransform", "clip-path", "mask", "filter", "text-anchor", "dominant-baseline", "alignment-baseline",
  "baseline-shift", "paint-order", "role", "tabindex", "overflow", "visibility", "display", "clip-rule",
  "shape-rendering", "text-rendering", "vector-effect", "letter-spacing", "word-spacing", "text-decoration",
  "textLength", "lengthAdjust", "spreadMethod", "fx", "fy", "fr", "markerWidth", "markerHeight", "markerUnits",
  "refX", "refY", "orient", "filterUnits", "primitiveUnits", "clipPathUnits", "maskUnits", "maskContentUnits",
  "patternUnits", "patternContentUnits", "patternTransform", "in", "in2", "result", "stdDeviation", "values",
  "type", "mode", "k1", "k2", "k3", "k4", "operator", "surfaceScale", "diffuseConstant", "specularConstant",
  "specularExponent", "azimuth", "elevation", "baseFrequency", "numOctaves", "seed", "order", "kernelMatrix",
  "scale", "xChannelSelector", "yChannelSelector", "tableValues", "slope", "intercept", "amplitude", "exponent",
  "radius", "edgeMode", "divisor", "bias", "targetX", "targetY", "preserveAlpha", "stitchTiles", "z",
  "limitingConeAngle", "pointsAtX", "pointsAtY", "pointsAtZ", "version", "xmlns", "xmlns:xlink",
  "href", "xlink:href", "xml:space",
];
const ATTR_MAP = new Map(ATTRS.map((a) => [a.toLowerCase(), a]));
const ATTR_PREFIX = /^(?:fill|stroke|marker-|font-|aria-|data-|flood-|lighting-|stop-|color)[a-z0-9_.-]*$/;
const NO_CSS_CHECK = /^(?:id|class|d|points|role|data-.*|aria-.*)$/;
/** Attributes that are inert text (never fetched or interpreted as URLs): exempt from the "no URL-ish value" rule. */
const NO_URL_CHECK = /^(?:id|class|role|data-.*|aria-.*)$/;
const XMLNS_VALUES: Record<string, string> = {
  xmlns: "http://www.w3.org/2000/svg",
  "xmlns:xlink": "http://www.w3.org/1999/xlink",
};

const isWs = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\f" || c === "\r";
const isAlpha = (c: string | undefined) => c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z"));
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿\uD800-\uDFFF]/g;

/* ------------------------------ entities ------------------------------- */

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function cp(n: number): string {
  if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return "�";
  return String.fromCodePoint(n);
}

function decodeEntities(s: string): string {
  return s.replace(/&(?:#[xX]([0-9a-fA-F]{1,8});?|#([0-9]{1,10});?|(amp|lt|gt|quot|apos);)/g, (_m, h, d, n) =>
    n ? NAMED[n] : cp(h ? parseInt(h, 16) : parseInt(d, 10)),
  );
}

function stripControl(s: string): string {
  return s.replace(CONTROL, "");
}

function escAttr(s: string): string {
  return stripControl(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Text node: keep well-formed entity references, escape everything else. */
function escText(s: string): string {
  return stripControl(s)
    .replace(/&(?!(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/* --------------------------------- CSS --------------------------------- */

function cssUnescape(s: string): string {
  return s
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_m, h) => cp(parseInt(h, 16)))
    .replace(/\\\r?\n/g, "")
    .replace(/\\([\s\S])/g, "$1");
}

const CSS_BAD = [
  "@import", "image-set(", "expression(", "javascript:", "vbscript:", "behavior", "-moz-binding",
  "image(", "src(", "cross-fade(", "element(", "paint(", "attr(",
];

/** True when the (decoded) CSS text could load an external resource or run script. */
function cssBad(text: string): boolean {
  const t = asciiLower(cssUnescape(text)).replace(CONTROL, "");
  if (CSS_BAD.some((b) => t.includes(b))) return true;
  const re = /url\s*\(\s*(["']?)\s*(.?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) if (m[2] !== "#") return true;
  return false;
}

/**
 * Split decoded CSS into top-level statements (declarations, rules, at-rules). Returns null if the
 * text cannot be parsed safely (unterminated comment/string, unbalanced braces or parens).
 */
function cssStatements(css: string): string[] | null {
  let text = "";
  for (let i = 0; i < css.length; ) {
    if (css[i] === "/" && css[i + 1] === "*") {
      const e = css.indexOf("*/", i + 2);
      if (e < 0) return null;
      text += " ";
      i = e + 2;
    } else text += css[i++];
  }
  const out: string[] = [];
  let start = 0;
  let brace = 0;
  let paren = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        if (text[j] === "\\") j++;
        else if (text[j] === "\n") return null;
        j++;
      }
      if (j >= text.length) return null;
      i = j;
    } else if (c === "(") paren++;
    else if (c === ")") {
      if (--paren < 0) return null;
    } else if (c === "{") brace++;
    else if (c === "}") {
      if (--brace < 0) return null;
      if (brace === 0 && paren === 0) {
        out.push(text.slice(start, i + 1));
        start = i + 1;
      }
    } else if (c === ";" && brace === 0 && paren === 0) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (brace !== 0 || paren !== 0) return null;
  if (text.slice(start).trim()) out.push(text.slice(start));
  return out;
}

const SIMPLE_SEL = /^[.#][A-Za-z0-9_-]+(?:[.#][A-Za-z0-9_-]+|:[A-Za-z-]+)*$/;
const PSEUDO_ELEMENTS = new Set(["before", "after", "first-line", "first-letter", "backdrop", "marker", "selection", "placeholder", "cue"]);

/** True when every selector in the list consists only of class/id compounds (so it cannot reach the host page). */
function scopedSelectorList(sel: string): boolean {
  return sel.split(",").every((one) => {
    const t = one.trim();
    if (t === "") return false;
    return t.split(/\s*[>+~]\s*|\s+/).every((c) => {
      if (!SIMPLE_SEL.test(c)) return false;
      for (const m of c.matchAll(/:([A-Za-z-]+)/g)) if (PSEUDO_ELEMENTS.has(asciiLower(m[1]))) return false;
      return true;
    });
  });
}

/** Rewrite url(#x) to url(#<prefix>x). */
function nsUrls(s: string, prefix: string): string {
  return s.replace(/url\(\s*(["']?)\s*#([^)"'\s]*)\s*\1\s*\)/gi, (_m, q, id) => `url(${q}#${prefix}${id}${q})`);
}

/** After namespacing every remaining url() must point into this icon's own prefix. */
function nsUrlsOk(s: string, prefix: string): boolean {
  for (const m of s.matchAll(/url\s*\(\s*["']?\s*([^)"'\s]*)/gi)) if (!m[1].startsWith("#" + prefix)) return false;
  return true;
}

/**
 * Keep only rules `<class/id selectors>{...}` (sheet) or plain declarations (decls); everything else is dropped.
 * With `prefix`, every `.name` / `#name` selector token and every url(#x) is namespaced.
 */
function cleanCss(raw: string, mode: "sheet" | "decls", prefix?: string): string | null {
  const stmts = cssStatements(decodeEntities(raw));
  if (!stmts) return null;
  const kept: string[] = [];
  for (const st of stmts) {
    let s = st.trim();
    if (!s || s.includes("<") || cssBad(s)) continue;
    if (prefix !== undefined && s.includes("\\")) continue;
    const b = s.indexOf("{");
    if (mode === "decls") {
      if (b >= 0 || s.includes("}") || s.startsWith("@")) continue;
      if (prefix !== undefined) {
        s = nsUrls(s, prefix);
        if (!nsUrlsOk(s, prefix)) continue;
      }
    } else {
      if (b < 0 || !s.endsWith("}") || s.startsWith("@")) continue;
      const body = s.slice(b + 1, -1);
      if (body.includes("{") || body.includes("}") || !scopedSelectorList(s.slice(0, b))) continue;
      if (prefix !== undefined) {
        const sel = s.slice(0, b).replace(/([.#])([A-Za-z0-9_-]+)/g, (_m, c, n) => `${c}${prefix}${n}`);
        const rest = nsUrls(s.slice(b), prefix);
        if (!nsUrlsOk(rest, prefix)) continue;
        s = sel + rest;
      }
    }
    kept.push(stripControl(s).replace(/&/g, "&amp;").replace(/>/g, "&gt;"));
  }
  return kept.join("\n");
}

/* ------------------------------ tokeniser ------------------------------ */

interface Tag {
  end: number;
  name: string;
  isEnd: boolean;
  selfClosing: boolean;
  attrs: Array<{ name: string; value: string }>;
}

/** Per-input scan facts that make `parseTag` linear overall (see there). */
interface ScanCtx {
  /** Index of the last ">" (-1 when none): a tag can only end at a ">". */
  lastGt: number;
  /** Index of the last double / single quote (-1 when none): a quote after it cannot be closed. */
  lastQ: { '"': number; "'": number };
  /** failed[p] = 1: a scan that is between attributes at position p is known to end unterminated. */
  failed: Uint8Array;
}

function scanCtx(s: string): ScanCtx {
  return { lastGt: s.lastIndexOf(">"), lastQ: { '"': s.lastIndexOf('"'), "'": s.lastIndexOf("'") }, failed: new Uint8Array(s.length + 1) };
}

/**
 * Parse a tag starting at `s[start] === "<"` per the HTML tokeniser rules; null if unterminated.
 *
 * Work is linear over all calls on one input: whether a scan fails depends only on the position it is at
 * when it is between attributes (the top of the loop), not on where the tag started. A failing scan
 * records every such position it passed in `ctx.failed`, and any later scan that reaches one stops at
 * once, so no stretch of text is scanned twice by failing scans. A position after the last ">" can never
 * succeed, and a quote after the last matching quote character can never be closed (both O(1) checks).
 */
function parseTag(s: string, start: number, ctx: ScanCtx): Tag | null {
  if (start > ctx.lastGt) return null;
  const { lastGt, lastQ, failed } = ctx;
  const visited: number[] = [];
  const fail = (): null => {
    for (const p of visited) failed[p] = 1;
    return null;
  };
  let i = start + 1;
  const isEnd = s[i] === "/";
  if (isEnd) i++;
  const ns = i;
  while (i < s.length && !isWs(s[i]) && s[i] !== "/" && s[i] !== ">") i++;
  const name = s.slice(ns, i);
  const attrs: Tag["attrs"] = [];
  for (;;) {
    if (i > lastGt || failed[i]) return fail();
    visited.push(i);
    while (i < s.length && (isWs(s[i]) || (s[i] === "/" && s[i + 1] !== ">"))) i++;
    if (i >= s.length) return fail();
    if (s[i] === ">") return { end: i + 1, name, isEnd, selfClosing: false, attrs };
    if (s[i] === "/") return { end: i + 2, name, isEnd, selfClosing: true, attrs };
    const as = i++;
    while (i < s.length && !isWs(s[i]) && s[i] !== "/" && s[i] !== ">" && s[i] !== "=") i++;
    const aname = s.slice(as, i);
    let j = i;
    while (j < s.length && isWs(s[j])) j++;
    let value = "";
    if (s[j] === "=") {
      i = j + 1;
      while (i < s.length && isWs(s[i])) i++;
      const q = s[i];
      if (q === '"' || q === "'") {
        if (i >= lastQ[q]) return fail(); // no closing quote anywhere after this one
        const e = s.indexOf(q, i + 1);
        value = s.slice(i + 1, e);
        i = e + 1;
      } else {
        const vs = i;
        while (i < s.length && !isWs(s[i]) && s[i] !== ">") i++;
        if (i >= s.length) return fail();
        value = s.slice(vs, i);
      }
    }
    attrs.push({ name: aname, value });
  }
}

/** Index just after the end tag matching `name` (or end of input). */
function skipRaw(s: string, low: string, from: number, name: string): { body: number; next: number } {
  const needle = "</" + name;
  let k = from;
  for (;;) {
    k = low.indexOf(needle, k);
    if (k < 0) return { body: s.length, next: s.length };
    const after = low[k + needle.length];
    if (after === undefined || isWs(after) || after === "/" || after === ">") {
      const e = s.indexOf(">", k);
      return { body: k, next: e < 0 ? s.length : e + 1 };
    }
    k += needle.length;
  }
}

export interface SanitizeOptions {
  /** Namespace ids, classes, url(#), href(#) and CSS selectors with this prefix. */
  prefix?: string;
  /** Drop the renderer's own data-node/group/edge/note/badge/legend attributes (matched by exact parsed name). */
  stripHooks?: boolean;
  /** Treat the input as one icon: only the first root <svg> is kept (its attributes are returned separately). */
  icon?: boolean;
}
export interface AttrOut {
  name: string;
  /** Already escaped for use inside double quotes. */
  value: string;
}

const HOOKS = new Set(["data-node", "data-group", "data-edge", "data-edge-label", "data-note", "data-badge", "data-legend"]);
const ID_REFS = new Set([
  "aria-labelledby", "aria-describedby", "aria-owns", "aria-controls", "aria-details", "aria-flowto",
  "aria-activedescendant", "aria-errormessage",
]);

function cleanAttrList(attrs: Array<{ name: string; value: string }>, o: SanitizeOptions): AttrOut[] {
  const prefix = o.prefix;
  const seen = new Set<string>();
  const out: AttrOut[] = [];
  for (const { name, value } of attrs) {
    const lname = asciiLower(name);
    if (seen.has(lname)) continue;
    seen.add(lname);
    if (o.stripHooks && HOOKS.has(lname)) continue;
    const canon = ATTR_MAP.get(lname) ?? (ATTR_PREFIX.test(lname) ? lname : undefined);
    if (!canon) continue;
    let v: string;
    if (canon === "xmlns" || canon === "xmlns:xlink") {
      if (value !== XMLNS_VALUES[canon]) continue;
      v = value;
    } else if (canon === "href" || canon === "xlink:href") {
      v = decodeEntities(value).replace(/[\s\u0000-\u001f]+/g, "");
      if (!v.startsWith("#") || cssBad(v)) continue;
      if (prefix !== undefined) v = "#" + prefix + v.slice(1);
    } else if (canon === "style") {
      const c = cleanCss(value, "decls", prefix);
      if (!c) continue;
      v = c.replace(/&amp;/g, "&").replace(/&gt;/g, ">").replace(/\n/g, " ");
    } else if (canon === "id") {
      v = decodeEntities(value);
      if (prefix !== undefined) v = prefix + v;
    } else if (canon === "class" || (prefix !== undefined && ID_REFS.has(canon))) {
      v = decodeEntities(value);
      if (prefix !== undefined)
        v = v.split(/\s+/).filter(Boolean).map((c) => prefix + c).join(" ");
      if (v === "") continue;
    } else {
      v = decodeEntities(value);
      if (!NO_CSS_CHECK.test(canon) && cssBad(v)) continue;
      if (prefix !== undefined && !NO_CSS_CHECK.test(canon)) {
        if (v.includes("\\")) continue;
        v = nsUrls(v, prefix);
        if (!nsUrlsOk(v, prefix)) continue;
      }
    }
    if (canon !== "xmlns" && canon !== "xmlns:xlink" && !NO_URL_CHECK.test(canon) && /(?:https?:)?\/\/|data:/i.test(v)) continue; // no URL-ish values anywhere
    out.push({ name: canon, value: escAttr(v) });
  }
  return out;
}

const attrString = (l: AttrOut[]) => l.map((a) => ` ${a.name}="${a.value}"`).join("");

function run(s: string, o: SanitizeOptions): { out: string; rootAttrs: AttrOut[] | null } {
  const icon = !!o.icon;
  const low = asciiLower(s);
  let out = "";
  let i = 0;
  let started = !icon;
  let done = false;
  let rootAttrs: AttrOut[] | null = null;
  const stack: string[] = [];
  const ctx = scanCtx(s);
  const open = new Map<string, number>(); // how many elements of each name are on the stack
  const push = (n: string) => {
    stack.push(n);
    open.set(n, (open.get(n) ?? 0) + 1);
  };
  const pop = (): string => {
    const n = stack.pop()!;
    open.set(n, open.get(n)! - 1);
    return n;
  };
  const put = (x: string) => {
    if (started) out += x;
  };
  while (i < s.length && !done) {
    if (s[i] !== "<") {
      let e = s.indexOf("<", i);
      if (e < 0) e = s.length;
      put(escText(s.slice(i, e)));
      i = e;
      continue;
    }
    const n1 = s[i + 1];
    if (n1 === "!" || n1 === "?") {
      if (s.startsWith("<!--", i)) {
        let e: number;
        if (s.startsWith("<!-->", i)) e = i + 5;
        else if (s.startsWith("<!--->", i)) e = i + 6;
        else {
          const a = s.indexOf("-->", i + 4);
          const b = s.indexOf("--!>", i + 4);
          const c = [a, b].filter((x) => x >= 0);
          e = c.length ? Math.min(...c) + (Math.min(...c) === a ? 3 : 4) : s.length;
        }
        i = e;
        continue;
      }
      if (s.startsWith("<![CDATA[", i)) {
        const e = s.indexOf("]]>", i + 9);
        i = e < 0 ? s.length : e + 3;
        continue;
      }
      if (n1 === "?" || low.startsWith("<!doctype", i)) {
        const e = s.indexOf(">", i);
        i = e < 0 ? s.length : e + 1;
        continue;
      }
      put("&lt;");
      i++;
      continue;
    }
    if (!(isAlpha(n1) || (n1 === "/" && isAlpha(s[i + 2])))) {
      put("&lt;");
      i++;
      continue;
    }
    const tag = parseTag(s, i, ctx);
    if (!tag) {
      put("&lt;");
      i++;
      continue;
    }
    const lname = asciiLower(tag.name);
    const canon = ELEMENT_MAP.get(lname);
    i = tag.end;
    if (!canon) {
      if (!tag.isEnd && !tag.selfClosing && RAW_DROP.has(lname)) i = skipRaw(s, low, i, lname).next;
      continue;
    }
    if (!started) {
      // icon mode: nothing counts until the first root <svg> start tag
      if (canon !== "svg" || tag.isEnd) continue;
      started = true;
      rootAttrs = cleanAttrList(tag.attrs, o);
      if (tag.selfClosing) done = true;
      else push("svg");
      continue;
    }
    const top = stack[stack.length - 1];
    const textOnly = top === "title" || top === "desc";
    if (tag.isEnd) {
      // only close elements that are actually open; implicitly close everything opened inside them
      if (!open.get(canon)) continue; // nothing of that name is open: dropped in O(1)
      const at = textOnly ? (canon === top ? stack.length - 1 : -1) : stack.lastIndexOf(canon);
      if (at < 0) continue;
      while (stack.length > at) {
        const n = pop();
        const isRoot = stack.length === 0 && (icon || n === "svg");
        if (!(icon && isRoot)) out += `</${n}>`;
        if (isRoot) {
          done = true; // everything after the root element is dropped
          break;
        }
      }
      continue;
    }
    if (canon === "style") {
      if (tag.selfClosing) continue;
      const r = skipRaw(s, low, i, "style");
      i = r.next;
      if (textOnly) continue;
      const css = cleanCss(s.slice(tag.end, r.body), "sheet", o.prefix);
      if (css === null) continue;
      out += `<style>${css}</style>`;
      continue;
    }
    if (textOnly) continue; // inside <title>/<desc> the browser parses HTML: emit text only
    const openTag = `<${canon}${attrString(cleanAttrList(tag.attrs, o))}`;
    if (tag.selfClosing) {
      // never emit self-closing title/desc: the browser would switch parsing mode for what follows
      out += canon === "title" || canon === "desc" ? `${openTag}></${canon}>` : `${openTag}/>`;
      if (!icon && canon === "svg" && stack.length === 0) done = true;
    } else {
      out += `${openTag}>`;
      push(canon);
    }
  }
  while (stack.length) {
    const n = pop();
    if (!(icon && stack.length === 0)) out += `</${n}>`;
  }
  return { out, rootAttrs };
}

/** Sanitise a whole SVG document (or fragment) for embedding in HTML. */
export function sanitizeSvg(input: string): string {
  return run(input, {}).out;
}

/**
 * Sanitise and namespace one vendor icon in isolation. Returns the root's attributes and the balanced inner
 * markup (root element itself not included), or null if the input has no root <svg>.
 */
export function sanitizeIcon(raw: string, prefix: string): { attrs: AttrOut[]; inner: string } | null {
  const r = run(raw, { prefix, stripHooks: true, icon: true });
  return r.rootAttrs ? { attrs: r.rootAttrs, inner: r.out } : null;
}
