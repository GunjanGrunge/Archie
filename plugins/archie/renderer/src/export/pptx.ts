import { clientAssumptions, clientNotes } from "./client-text.js";
import PptxModule from "pptxgenjs";
import type { Diagram } from "../schema.js";

// pptxgenjs ships CJS typings; under NodeNext the default import is the module namespace.
type Mod = typeof PptxModule;
type PptxGenJS = InstanceType<Mod["default"]>;
const PptxCtor = ((PptxModule as unknown as { default?: unknown }).default ?? PptxModule) as unknown as new () => PptxGenJS;

const FONT = "Calibri";
const TITLE_COLOR = "0F172A";
const BODY_COLOR = "334155";
const ACCENT = "0078D4";
const SLIDE_W = 13.33;
const SLIDE_H = 7.5;
const MARGIN_X = 0.6;
const CONTENT_W = SLIDE_W - 2 * MARGIN_X;
const BODY_Y = 1.5;
const BODY_H = 5.4;
const BODY_PT = 16;
const MAX_BULLETS = 7;
const MAX_WALKTHROUGH = 8;
/** The deck never has more slides than this, whatever the diagram. */
export const MAX_SLIDES = 20;
/** Page caps per section; a section that needs more ends with an "N more ... HTML page" line. */
const CAP_REQUIREMENTS = 2;
const CAP_SUMMARY = 2;
const CAP_WALKTHROUGH = 4;
const CAP_SECURITY = 2;
const CAP_COST_RISKS = 3;
const CAP_ASSUMPTIONS = 3;
const MAX_NEXT_STEPS = 6;

// ---- Central text-fit model (every text box uses it) ----------------------------------------------
const CHAR_EM = 0.55; // average Latin glyph width, in em
const WIDTH_SAFETY = 0.9; // word-wrap loss margin on width
const HEIGHT_SAFETY = 0.9; // safety margin on height
const LINE_H = 1.2; // line height, in em
const PARA_AFTER_PT = 6;
const HEAD_BEFORE_PT = 8;
const BULLET_INDENT_IN = 0.25;

/** Weighted width: wide (CJK, Hangul, fullwidth) = 2, combining marks = 0, everything else = 1. */
function charWeight(cp: number): number {
  if (cp >= 0x2e80) return 2;
  if (cp === 0x200b) return 0; // zero-width space (inserted at hard-split points)
  if (cp >= 0x0300 && cp <= 0x036f) return 0;
  return 1;
}
function weight(s: string): number {
  let n = 0;
  for (const ch of s) n += charWeight(ch.codePointAt(0)!);
  return n;
}

interface Box {
  w: number; // inches
  h: number;
  pt: number;
  indent: number; // inches taken by a bullet
}

/** Weighted units that fit on one line of the box. */
function unitsPerLine(b: Box): number {
  return Math.max(1, Math.floor(((b.w - b.indent) * 72 * WIDTH_SAFETY) / (CHAR_EM * b.pt)));
}
const lineHeightPt = (b: Box): number => b.pt * LINE_H;
const capacityPt = (b: Box): number => b.h * 72 * HEIGHT_SAFETY;

/** Greedy word-wrap on weighted width; words wider than a line are hard-split by character. */
function wrapLines(text: string, units: number): string[] {
  return wrapLinesEx(text, units).lines;
}

/** Zero-width space: lets PowerPoint break inside an unbroken token without showing a space. */
const ZWSP = "\u200b";

/**
 * Like `wrapLines`; also reports for each line whether it continues an unbroken token that was hard-split
 * (`cont[i]`), so callers re-joining lines can use a zero-width space there instead of a space.
 */
function wrapLinesEx(text: string, units: number): { lines: string[]; cont: boolean[] } {
  const out: string[] = [];
  const cont: boolean[] = [];
  let line = "";
  let lineCont = false;
  let lw = 0;
  const push = () => {
    if (line) {
      out.push(line);
      cont.push(lineCont);
    }
    line = "";
    lineCont = false;
    lw = 0;
  };
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let ww = weight(word);
    if (ww > units) {
      push();
      let piece = "";
      let pw = 0;
      let splits = 0;
      for (const ch of word) {
        const cw = charWeight(ch.codePointAt(0)!);
        if (pw + cw > units && piece) {
          out.push(piece);
          cont.push(splits > 0);
          splits++;
          piece = "";
          pw = 0;
        }
        piece += ch;
        pw += cw;
      }
      line = piece;
      lineCont = splits > 0;
      lw = pw;
      continue;
    }
    if (line && lw + 1 + ww > units) push();
    line = line ? `${line} ${word}` : word;
    lw = line === word ? ww : lw + 1 + ww;
  }
  push();
  return out.length ? { lines: out, cont } : { lines: [""], cont: [false] };
}

/** Joins wrapped lines: a space between lines, a zero-width space where an unbroken token was hard-split. */
function joinLines(lines: string[], cont: boolean[], from = 0, to = lines.length): string {
  let t = "";
  for (let i = from; i < to; i++) t += (i > from ? (cont[i] ? ZWSP : " ") : "") + lines[i];
  return t;
}

/** Largest font size from `sizes` whose wrapped text fits the box; else the last size, text clamped with an ellipsis. */
function fitText(text: string, w: number, h: number, sizes: number[], maxLines: number): { text: string; pt: number } {
  for (const pt of sizes) {
    const b: Box = { w, h, pt, indent: 0 };
    const lines = wrapLines(text, unitsPerLine(b));
    if (lines.length <= maxLines && lines.length * lineHeightPt(b) <= capacityPt(b)) return { text, pt };
  }
  const pt = sizes[sizes.length - 1];
  const b: Box = { w, h, pt, indent: 0 };
  const max = Math.max(1, Math.min(maxLines, Math.floor(capacityPt(b) / lineHeightPt(b))));
  const units = unitsPerLine(b);
  const { lines, cont } = wrapLinesEx(text, units);
  if (lines.length <= max) return { text, pt };
  let last = lines[max - 1];
  while (last && weight(last) + 1 > units) last = last.slice(0, -1);
  return { text: joinLines([...lines.slice(0, max - 1), last.trimEnd() + "…"], cont), pt };
}

interface Entry {
  text: string;
  heading?: boolean;
  /** Emphasised lead-in rendered before `text` (walkthrough). */
  lead?: string;
  /** Continuation piece of an over-long item: rendered without a bullet. */
  cont?: boolean;
  /** "N more ... in the HTML page" line closing a capped section: not an item. */
  end?: boolean;
}

const full = (e: Entry): string => (e.lead ?? "") + e.text;

function entryCostPt(e: Entry, b: Box): number {
  const n = e.heading ? 1 : wrapLines(full(e), unitsPerLine(b)).length;
  return n * lineHeightPt(b) + PARA_AFTER_PT + (e.heading ? HEAD_BEFORE_PT : 0);
}

/** Split an item that cannot fit on a page (next to a repeated heading) into word-boundary pieces. */
function splitEntry(e: Entry, b: Box): Entry[] {
  const lineH = lineHeightPt(b);
  const headCost = lineH + PARA_AFTER_PT + HEAD_BEFORE_PT;
  const maxLines = Math.max(1, Math.floor((capacityPt(b) - headCost - PARA_AFTER_PT) / lineH));
  const { lines, cont } = wrapLinesEx(full(e), unitsPerLine(b));
  if (lines.length <= maxLines) return [e];
  const pieces: Entry[] = [];
  for (let i = 0; i < lines.length; i += maxLines) {
    const text = joinLines(lines, cont, i, Math.min(lines.length, i + maxLines));
    if (i === 0) {
      const lead = e.lead && text.startsWith(e.lead) ? e.lead : undefined;
      pieces.push(lead ? { lead, text: text.slice(lead.length) } : { text });
    } else {
      pieces.push({ text, cont: true });
    }
  }
  return pieces;
}

/**
 * Split entries into pages that fit the box: at most `maxItems` items per page and an estimated height
 * within the box capacity. Items too large for a page are split at word boundaries into continuation
 * pieces. A heading is repeated on a page that starts mid-list and never ends a page on its own.
 */
function paginate(entries: Entry[], b: Box, maxItems = MAX_BULLETS): Entry[][] {
  const cap = capacityPt(b);
  const pages: Entry[][] = [];
  let page: Entry[] = [];
  let used = 0;
  let items = 0;
  let heading: Entry | undefined;
  const cost = (e: Entry) => entryCostPt(e, b);
  const flush = () => {
    if (items > 0) pages.push(page);
    page = [];
    used = 0;
    items = 0;
  };
  for (const raw of entries) {
    if (raw.heading) {
      heading = raw;
      page.push(raw);
      used += cost(raw);
      continue;
    }
    for (const e of splitEntry(raw, b)) {
      const c = cost(e);
      if (items > 0 && ((!e.cont && items >= maxItems) || used + c > cap)) {
        const trailing: Entry[] = [];
        while (page.length && page[page.length - 1].heading) trailing.unshift(page.pop()!);
        flush();
        page = heading && !trailing.length ? [heading] : trailing;
        used = page.reduce((n, x) => n + cost(x), 0);
      }
      page.push(e);
      used += c;
      if (!e.cont) items++;
      else if (items === 0) items++;
    }
  }
  flush();
  return pages;
}

type TextProps = { text: string; options: Record<string, unknown> };
type Slide = ReturnType<PptxGenJS["addSlide"]>;

function addNumber(s: Slide): void {
  s.slideNumber = { x: SLIDE_W - 1.2, y: SLIDE_H - 0.5, w: 0.7, h: 0.3, fontFace: FONT, fontSize: 12, color: BODY_COLOR, align: "right" };
}

function newSlide(pres: PptxGenJS, title: string, cont: boolean): Slide {
  const s = pres.addSlide();
  s.background = { color: "FFFFFF" };
  s.addText(cont ? `${title} (cont.)` : title, {
    x: MARGIN_X, y: 0.4, w: CONTENT_W, h: 0.8,
    fontFace: FONT, fontSize: 30, bold: true, color: TITLE_COLOR, valign: "middle", margin: 0,
  });
  s.addShape("rect", { x: MARGIN_X, y: 1.25, w: 1.6, h: 0.05, fill: { color: ACCENT }, line: { color: ACCENT, width: 0 } });
  addNumber(s);
  return s;
}

function paragraphs(page: Entry[], bullets: boolean): TextProps[] {
  const out: TextProps[] = [];
  for (const e of page) {
    const base = { fontFace: FONT, fontSize: BODY_PT, color: BODY_COLOR, breakLine: true, paraSpaceAfter: PARA_AFTER_PT };
    if (e.heading) {
      out.push({ text: e.text, options: { ...base, bold: true, color: TITLE_COLOR, paraSpaceBefore: out.length ? HEAD_BEFORE_PT : 0 } });
    } else if (e.lead) {
      out.push({ text: e.lead, options: { ...base, bold: true, color: TITLE_COLOR, breakLine: false } });
      out.push({ text: e.text, options: base });
    } else {
      out.push({ text: e.text, options: { ...base, bullet: bullets && !e.cont ? { indent: 18 } : false } });
    }
  }
  return out;
}

const bodyBox = (bullets: boolean): Box => ({ w: CONTENT_W, h: BODY_H, pt: BODY_PT, indent: bullets ? BULLET_INDENT_IN : 0 });

const countItems = (es: Entry[]): number => es.filter((e) => !e.heading && !e.cont && !e.end).length;

const moreItems = (n: number): string => `${n} more ${n === 1 ? "item is" : "items are"} listed in the HTML page`;
const moreComponents = (n: number): string => `${n} more ${n === 1 ? "component is" : "components are"} described in the HTML page and in diagram.json`;

/**
 * `paginate`, limited to `maxPages`. When the content needs more pages, whole items are dropped from the end
 * (or the tail of an over-long one, marked with an ellipsis) are dropped from the end until the rest plus a
 * closing line (`ending(n)`, n = items left out) fits in `maxPages`.
 */
function cappedPages(entries: Entry[], b: Box, maxPages: number, ending: (n: number) => string, maxItems?: number): Entry[][] {
  const pages = paginate(entries, b, maxItems);
  if (pages.length <= maxPages) return pages;
  // Pre-split so that dropping from the end never cuts an item in the middle.
  const flat = entries.flatMap((e) => (e.heading ? [e] : splitEntry(e, b)));
  const total = countItems(flat);
  const kept = [...flat];
  for (;;) {
    const cand = paginate([...kept, { text: ending(total - countItems(kept)), cont: true, end: true }], b, maxItems);
    if (cand.length <= maxPages) return cand;
    // Drop the last piece; when that cuts into an item, the item ends in an ellipsis.
    const x = kept.pop();
    if (x?.cont && kept.length) {
      const last = kept[kept.length - 1];
      kept[kept.length - 1] = { ...last, text: last.text.replace(/…$/, "").trimEnd() + "…" };
    }
    while (kept.length && kept[kept.length - 1].heading) kept.pop();
    if (!kept.length) return cand.slice(0, maxPages);
  }
}

function emitList(pres: PptxGenJS, title: string, pages: Entry[][], bullets: boolean): void {
  pages.forEach((page, i) => {
    const s = newSlide(pres, title, i > 0);
    s.addText(paragraphs(page, bullets) as never, { x: MARGIN_X, y: BODY_Y, w: CONTENT_W, h: BODY_H, valign: "top", margin: 0 });
  });
}


const bullets = (xs: string[]): Entry[] => xs.map((text) => ({ text }));
const section = (heading: string, xs: string[]): Entry[] => (xs.length ? [{ text: heading, heading: true }, ...bullets(xs)] : []);

function pngSize(png: Buffer): { w: number; h: number } {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47 || png.toString("ascii", 12, 16) !== "IHDR")
    throw new Error("toPptx: png is not a PNG image");
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  if (!(w > 0) || !(h > 0)) throw new Error(`toPptx: png has invalid dimensions ${w}x${h}`);
  return { w, h };
}

export interface PptxView {
  /** "Network", "Security" or "Application": the slide is titled "<Diagram title> (<label> view)". */
  label: string;
  png: Buffer;
}

function addDiagramSlide(pres: PptxGenJS, caption: string, png: Buffer, size: { w: number; h: number }, alt: string): void {
  const s = pres.addSlide();
  s.background = { color: "FFFFFF" };
  const cap = fitText(caption, SLIDE_W - 1, 0.4, [14], 1);
  s.addText(cap.text, { x: 0.5, y: 0.2, w: SLIDE_W - 1, h: 0.4, fontFace: FONT, fontSize: cap.pt, color: BODY_COLOR, valign: "middle", margin: 0 });
  const areaX = 0.5, areaY = 0.75, areaW = SLIDE_W - 1, areaH = SLIDE_H - 0.75 - 0.6;
  const scale = Math.min(areaW / size.w, areaH / size.h);
  const w = size.w * scale, h = size.h * scale;
  s.addImage({ data: "image/png;base64," + png.toString("base64"), x: areaX + (areaW - w) / 2, y: areaY + (areaH - h) / 2, w, h, altText: alt });
  addNumber(s);
}

/** Shortens `text` at a word boundary so that it needs at most `maxLines` lines at `units` per line. */
function clampWords(text: string, units: number, maxLines: number): string {
  const { lines } = wrapLinesEx(text, units);
  if (lines.length <= maxLines) return text;
  const words = text.split(/\s+/).filter(Boolean);
  let lo = 0, hi = words.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (wrapLines(words.slice(0, mid).join(" ") + "…", units).length <= maxLines) lo = mid;
    else hi = mid - 1;
  }
  return words.slice(0, lo).join(" ") + "…";
}

/**
 * The deck. At most MAX_SLIDES slides for any diagram (see the caps above); text that does not fit ends a
 * section with an "N more ... in the HTML page" line. Client text goes through `client-text.ts`; `d` is
 * never modified. `opts.views` adds one picture slide per view right after the full diagram slide, as far
 * as the slide limit allows.
 */
export async function toPptx(d: Diagram, png: Buffer, numbering: Record<string, number>, opts: { views?: PptxView[] } = {}): Promise<Buffer> {
  const { w: pw, h: ph } = pngSize(png);
  const viewSizes = (opts.views ?? []).map((v) => ({ v, size: pngSize(v.png) }));

  const risks = clientNotes(d.risks);
  const openQuestions = clientNotes(d.openQuestions);
  const costNotes = clientNotes(d.costNotes);
  const securityNotes = clientNotes(d.securityNotes);
  const assumptions = clientAssumptions(d.assumptions);

  // ---- Plan every text section first, so the view slides get exactly the slides that are left ----
  const fits = d.summary.trim()
    ? [20, 18, 16].some((pt) => {
        const b: Box = { w: SLIDE_W - 1.8, h: 2.8, pt, indent: 0 };
        return wrapLines(d.summary, unitsPerLine(b)).length * lineHeightPt(b) <= capacityPt(b);
      })
    : true;
  const summaryPages = fits
    ? []
    : (() => {
        const b = bodyBox(false);
        const maxLines = Math.floor((capacityPt(b) - lineHeightPt(b) - PARA_AFTER_PT - HEAD_BEFORE_PT) / lineHeightPt(b));
        const text = clampWords(d.summary, unitsPerLine(b), CAP_SUMMARY * maxLines - 2);
        return paginate([{ text }], b).slice(0, CAP_SUMMARY);
      })();

  const reqPages = cappedPages([...section("Requirements", d.requirements), ...section("Use cases", d.useCases)], bodyBox(true), CAP_REQUIREMENTS, moreItems);

  const index = new Map(d.nodes.map((n, i) => [n.id, i]));
  const given = (id: string): number | undefined => (Number.isFinite(numbering[id]) ? numbering[id] : undefined);
  const maxNum = Math.max(0, ...d.nodes.map((n) => given(n.id) ?? 0));
  const nodes = [...d.nodes].sort((a, b) => {
    const x = given(a.id), y = given(b.id);
    if (x !== undefined && y !== undefined) return x - y || index.get(a.id)! - index.get(b.id)!;
    if (x !== undefined) return -1;
    if (y !== undefined) return 1;
    return index.get(a.id)! - index.get(b.id)!;
  });
  let k = 0;
  const walkEntries: Entry[] = nodes.map((n) => ({ lead: `${given(n.id) ?? maxNum + ++k}. ${n.label}`, text: n.note ? ` — ${n.note}` : "" }));
  const walkPages = cappedPages(walkEntries, bodyBox(false), CAP_WALKTHROUGH, moreComponents, MAX_WALKTHROUGH);

  const secPages = cappedPages(bullets(securityNotes), bodyBox(true), CAP_SECURITY, moreItems);

  // Cost and risks: two headed columns, paired page by page; a heading only where the column has items.
  // Highest priority first: the notes in the order given, cost before risks.
  const cols = [
    { heading: "Cost", items: costNotes },
    { heading: "Risks", items: risks },
  ].filter((c) => c.items.length);
  const colW = (CONTENT_W - 0.5) / 2;
  const HEAD_H = 0.55;
  const colBox: Box = { w: colW, h: BODY_H - HEAD_H, pt: BODY_PT, indent: BULLET_INDENT_IN };
  const colPages = cols.map((c) => cappedPages(bullets(c.items), colBox, CAP_COST_RISKS, moreItems));
  const costSlides = cols.length ? Math.max(...colPages.map((p) => p.length)) : 0;

  const assumptionEntries = section("Assumptions", assumptions);
  const questionEntries = section("Open questions", openQuestions);
  let asmPages = cappedPages([...assumptionEntries, ...questionEntries], bodyBox(true), CAP_ASSUMPTIONS, moreItems);
  // When something has to be left out, the questions (which need an answer) go first.
  if (asmPages.some((p) => p.some((e) => e.end))) asmPages = cappedPages([...questionEntries, ...assumptionEntries], bodyBox(true), CAP_ASSUMPTIONS, moreItems);

  // Next steps: plain derivation from open questions and risks
  const allSteps = [...openQuestions.map((q) => `Resolve: ${q}`), ...risks.map((r) => `Mitigate: ${r}`)];
  const stepPages = cappedPages(bullets(allSteps.slice(0, MAX_NEXT_STEPS)), bodyBox(true), 1, moreItems);

  const fixed =
    1 + summaryPages.length + reqPages.length + 1 + walkPages.length + secPages.length + costSlides + asmPages.length + stepPages.length;
  const views = viewSizes.slice(0, Math.max(0, MAX_SLIDES - fixed));

  // ---- Emit ----
  const pres = new PptxCtor();
  pres.layout = "LAYOUT_WIDE";
  pres.title = d.title;

  // 1. Title (+ summary when it fits at >= 16pt; otherwise on its own "Summary" slide(s))
  {
    const s = pres.addSlide();
    s.background = { color: "FFFFFF" };
    const TW = SLIDE_W - 1.8;
    const t = fitText(d.title, TW, 2.1, [40, 36, 32, 28], 3);
    s.addText(t.text, { x: 0.9, y: 1.2, w: TW, h: 2.1, fontFace: FONT, fontSize: t.pt, bold: true, color: TITLE_COLOR, valign: "bottom", margin: 0 });
    s.addShape("rect", { x: 0.9, y: 3.4, w: 2.2, h: 0.06, fill: { color: ACCENT }, line: { color: ACCENT, width: 0 } });
    if (d.summary.trim() && fits) {
      const SH = 2.8;
      let fit = 16;
      for (const pt of [20, 18, 16]) {
        const b: Box = { w: TW, h: SH, pt, indent: 0 };
        if (wrapLines(d.summary, unitsPerLine(b)).length * lineHeightPt(b) <= capacityPt(b)) {
          fit = pt;
          break;
        }
      }
      s.addText(d.summary, { x: 0.9, y: 3.7, w: TW, h: SH, fontFace: FONT, fontSize: fit, color: BODY_COLOR, valign: "top", margin: 0 });
    }
    addNumber(s);
  }
  emitList(pres, "Summary", summaryPages, false);

  // 2. Requirements and use cases
  emitList(pres, "Requirements and use cases", reqPages, true);

  // 3. Architecture diagram (and, for large diagrams, one slide per view)
  addDiagramSlide(pres, d.title, png, { w: pw, h: ph }, `Architecture diagram: ${d.title}`);
  for (const { v, size } of views) {
    const title = `${d.title} (${v.label} view)`;
    addDiagramSlide(pres, title, v.png, size, `Architecture diagram: ${title}`);
  }

  // 4. Component walkthrough, security, cost and risks, assumptions, next steps
  emitList(pres, "Component walkthrough", walkPages, false);
  emitList(pres, "Security and compliance", secPages, true);
  for (let i = 0; i < costSlides; i++) {
    const s = newSlide(pres, "Cost and risks", i > 0);
    cols.forEach((c, ci) => {
      const page = colPages[ci][i];
      if (!page) return;
      const x = MARGIN_X + ci * (colW + 0.5);
      s.addText(c.heading, { x, y: BODY_Y, w: colW, h: 0.4, fontFace: FONT, fontSize: 20, bold: true, color: ACCENT, margin: 0 });
      s.addText(paragraphs(page, true) as never, { x, y: BODY_Y + HEAD_H, w: colW, h: BODY_H - HEAD_H, valign: "top", margin: 0 });
    });
  }
  emitList(pres, "Assumptions and open questions", asmPages, true);
  emitList(pres, "Next steps", stepPages, true);

  const out = (await pres.write({ outputType: "nodebuffer" })) as Buffer | Uint8Array;
  return Buffer.from(out);
}
