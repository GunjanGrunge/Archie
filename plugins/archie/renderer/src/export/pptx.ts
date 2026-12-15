import { displayAssumption } from "./html.js";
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

function listSlides(pres: PptxGenJS, title: string, entries: Entry[], opts: { bullets?: boolean; maxItems?: number } = {}): void {
  const bullets = opts.bullets ?? true;
  paginate(entries, bodyBox(bullets), opts.maxItems).forEach((page, i) => {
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

export async function toPptx(d: Diagram, png: Buffer, numbering: Record<string, number>): Promise<Buffer> {
  const { w: pw, h: ph } = pngSize(png);
  const pres = new PptxCtor();
  pres.layout = "LAYOUT_WIDE";
  pres.title = d.title;

  // 1. Title (+ summary when it fits at >= 16pt; otherwise on its own "Summary" slide(s))
  let summarySeparate = false;
  {
    const s = pres.addSlide();
    s.background = { color: "FFFFFF" };
    const TW = SLIDE_W - 1.8;
    const t = fitText(d.title, TW, 2.1, [40, 36, 32, 28], 3);
    s.addText(t.text, { x: 0.9, y: 1.2, w: TW, h: 2.1, fontFace: FONT, fontSize: t.pt, bold: true, color: TITLE_COLOR, valign: "bottom", margin: 0 });
    s.addShape("rect", { x: 0.9, y: 3.4, w: 2.2, h: 0.06, fill: { color: ACCENT }, line: { color: ACCENT, width: 0 } });
    if (d.summary.trim()) {
      const SH = 2.8;
      let fit: number | undefined;
      for (const pt of [20, 18, 16]) {
        const b: Box = { w: TW, h: SH, pt, indent: 0 };
        if (wrapLines(d.summary, unitsPerLine(b)).length * lineHeightPt(b) <= capacityPt(b)) {
          fit = pt;
          break;
        }
      }
      if (fit) s.addText(d.summary, { x: 0.9, y: 3.7, w: TW, h: SH, fontFace: FONT, fontSize: fit, color: BODY_COLOR, valign: "top", margin: 0 });
      else summarySeparate = true;
    }
    addNumber(s);
  }
  if (summarySeparate) listSlides(pres, "Summary", [{ text: d.summary }], { bullets: false });

  // 2. Requirements and use cases
  listSlides(pres, "Requirements and use cases", [...section("Requirements", d.requirements), ...section("Use cases", d.useCases)]);

  // 3. Architecture diagram: fit inside margins, centred, title as a small one-line caption
  {
    const s = pres.addSlide();
    s.background = { color: "FFFFFF" };
    const cap = fitText(d.title, SLIDE_W - 1, 0.4, [14], 1);
    s.addText(cap.text, { x: 0.5, y: 0.2, w: SLIDE_W - 1, h: 0.4, fontFace: FONT, fontSize: cap.pt, color: BODY_COLOR, valign: "middle", margin: 0 });
    const areaX = 0.5, areaY = 0.75, areaW = SLIDE_W - 1, areaH = SLIDE_H - 0.75 - 0.6;
    const scale = Math.min(areaW / pw, areaH / ph);
    const w = pw * scale, h = ph * scale;
    s.addImage({ data: "image/png;base64," + png.toString("base64"), x: areaX + (areaW - w) / 2, y: areaY + (areaH - h) / 2, w, h, altText: `Architecture diagram: ${d.title}` });
    addNumber(s);
  }

  // 4+. Component walkthrough
  {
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
    const entries: Entry[] = nodes.map((n) => ({
      lead: `${given(n.id) ?? maxNum + ++k}. ${n.label}`,
      text: n.note ? ` — ${n.note}` : "",
    }));
    listSlides(pres, "Component walkthrough", entries, { bullets: false, maxItems: MAX_WALKTHROUGH });
  }

  // Security and compliance
  listSlides(pres, "Security and compliance", bullets(d.securityNotes));

  // Cost and risks: two headed columns, paired page by page; a heading only where the column has items
  if (d.costNotes.length || d.risks.length) {
    const cols = [
      { heading: "Cost", items: d.costNotes },
      { heading: "Risks", items: d.risks },
    ].filter((c) => c.items.length);
    const colW = (CONTENT_W - 0.5) / 2;
    const HEAD_H = 0.55;
    const colBox: Box = { w: colW, h: BODY_H - HEAD_H, pt: BODY_PT, indent: BULLET_INDENT_IN };
    const paged = cols.map((c) => paginate(bullets(c.items), colBox));
    const n = Math.max(...paged.map((p) => p.length));
    for (let i = 0; i < n; i++) {
      const s = newSlide(pres, "Cost and risks", i > 0);
      cols.forEach((c, ci) => {
        const page = paged[ci][i];
        if (!page) return;
        const x = MARGIN_X + ci * (colW + 0.5);
        s.addText(c.heading, { x, y: BODY_Y, w: colW, h: 0.4, fontFace: FONT, fontSize: 20, bold: true, color: ACCENT, margin: 0 });
        s.addText(paragraphs(page, true) as never, { x, y: BODY_Y + HEAD_H, w: colW, h: BODY_H - HEAD_H, valign: "top", margin: 0 });
      });
    }
  }

  // Assumptions and open questions
  listSlides(pres, "Assumptions and open questions", [...section("Assumptions", d.assumptions.map(displayAssumption)), ...section("Open questions", d.openQuestions)]);

  // Next steps: plain derivation from open questions and risks, max 6 bullets
  const steps = [...d.openQuestions.map((q) => `Resolve: ${q}`), ...d.risks.map((r) => `Mitigate: ${r}`)].slice(0, 6);
  listSlides(pres, "Next steps", bullets(steps));

  const out = (await pres.write({ outputType: "nodebuffer" })) as Buffer | Uint8Array;
  return Buffer.from(out);
}
