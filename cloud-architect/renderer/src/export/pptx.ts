import PptxModule from "pptxgenjs";

// pptxgenjs ships CJS typings; under NodeNext the default import is the module namespace.
type Mod = typeof PptxModule;
type PptxGenJS = InstanceType<Mod["default"]>;
const PptxCtor = ((PptxModule as unknown as { default?: unknown }).default ?? PptxModule) as unknown as new () => PptxGenJS;
import type { Diagram } from "../schema.js";

const FONT = "Calibri";
const TITLE_COLOR = "0F172A";
const BODY_COLOR = "334155";
const ACCENT = "0078D4";
const SLIDE_W = 13.33;
const SLIDE_H = 7.5;
const MARGIN_X = 0.6;
const BODY_Y = 1.5;
const BODY_H = 5.4;
const BODY_PT = 16;

/** Deterministic text-fit rule: at most this many bullets and estimated wrapped lines per slide. */
const MAX_BULLETS = 7;
const MAX_WALKTHROUGH = 8;
const LINE_BUDGET = 15;
const CHARS_PER_LINE_FULL = 100;
const CHARS_PER_LINE_COLUMN = 50;

interface Entry {
  text: string;
  heading?: boolean;
  /** Optional emphasised lead-in rendered before `text` (walkthrough). */
  lead?: string;
}

const lines = (e: Entry, cpl: number): number =>
  e.heading ? 1.5 : Math.max(1, Math.ceil(((e.lead?.length ?? 0) + e.text.length) / cpl));

/**
 * Split entries into pages. A page holds at most `maxItems` non-heading entries and `LINE_BUDGET`
 * estimated lines; an entry is never split but always fits alone on a page. A heading is repeated
 * at the top of a page that starts mid-list and never ends a page on its own.
 */
function paginate(entries: Entry[], cpl: number, maxItems = MAX_BULLETS): Entry[][] {
  const pages: Entry[][] = [];
  let page: Entry[] = [];
  let used = 0;
  let items = 0;
  let heading: Entry | undefined;
  const flush = () => {
    if (items > 0) pages.push(page);
    page = [];
    used = 0;
    items = 0;
  };
  for (const e of entries) {
    if (e.heading) {
      heading = e;
      page.push(e);
      used += lines(e, cpl);
      continue;
    }
    const cost = lines(e, cpl);
    if (items > 0 && (items >= maxItems || used + cost > LINE_BUDGET)) {
      // drop a trailing heading that belongs to the next page
      const trailing: Entry[] = [];
      while (page.length && page[page.length - 1].heading) trailing.unshift(page.pop()!);
      flush();
      page = heading && !trailing.length ? [heading] : trailing;
      used = page.reduce((n, x) => n + lines(x, cpl), 0);
    }
    page.push(e);
    used += cost;
    items++;
  }
  flush();
  return pages;
}

type TextProps = { text: string; options: Record<string, unknown> };
type Slide = ReturnType<PptxGenJS["addSlide"]>;

function newSlide(pres: PptxGenJS, title: string, cont: boolean): Slide {
  const s = pres.addSlide();
  s.background = { color: "FFFFFF" };
  s.addText(cont ? `${title} (cont.)` : title, {
    x: MARGIN_X, y: 0.4, w: SLIDE_W - 2 * MARGIN_X, h: 0.8,
    fontFace: FONT, fontSize: 30, bold: true, color: TITLE_COLOR, valign: "middle", margin: 0,
  });
  s.addShape("rect", { x: MARGIN_X, y: 1.25, w: 1.6, h: 0.05, fill: { color: ACCENT }, line: { color: ACCENT, width: 0 } });
  addNumber(s);
  return s;
}

function addNumber(s: Slide): void {
  s.slideNumber = { x: SLIDE_W - 1.2, y: SLIDE_H - 0.5, w: 0.7, h: 0.3, fontFace: FONT, fontSize: 12, color: BODY_COLOR, align: "right" };
}

function paragraphs(page: Entry[], bullets: boolean): TextProps[] {
  const out: TextProps[] = [];
  for (const e of page) {
    const base = { fontFace: FONT, fontSize: BODY_PT, color: BODY_COLOR, breakLine: true, paraSpaceAfter: 6 };
    if (e.heading) {
      out.push({ text: e.text, options: { ...base, bold: true, color: TITLE_COLOR, paraSpaceBefore: out.length ? 8 : 0 } });
    } else if (e.lead) {
      out.push({ text: e.lead, options: { ...base, bold: true, color: TITLE_COLOR, breakLine: false } });
      out.push({ text: e.text, options: base });
    } else {
      out.push({ text: e.text, options: { ...base, bullet: bullets ? { indent: 18 } : false } });
    }
  }
  return out;
}

function listSlides(pres: PptxGenJS, title: string, entries: Entry[], opts: { bullets?: boolean; maxItems?: number } = {}): void {
  paginate(entries, CHARS_PER_LINE_FULL, opts.maxItems).forEach((page, i) => {
    const s = newSlide(pres, title, i > 0);
    s.addText(paragraphs(page, opts.bullets ?? true), {
      x: MARGIN_X, y: BODY_Y, w: SLIDE_W - 2 * MARGIN_X, h: BODY_H, valign: "top", margin: 0,
    });
  });
}

const bullets = (xs: string[]): Entry[] => xs.map((text) => ({ text }));
const section = (heading: string, xs: string[]): Entry[] => (xs.length ? [{ text: heading, heading: true }, ...bullets(xs)] : []);

function pngSize(png: Buffer): { w: number; h: number } {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new Error("toPptx: png is not a PNG image");
  return { w: png.readUInt32BE(16), h: png.readUInt32BE(20) };
}

export async function toPptx(d: Diagram, png: Buffer, numbering: Record<string, number>): Promise<Buffer> {
  const { w: pw, h: ph } = pngSize(png);
  const pres = new PptxCtor();
  pres.layout = "LAYOUT_WIDE";
  pres.title = d.title;

  // 1. Title
  {
    const s = pres.addSlide();
    s.background = { color: "FFFFFF" };
    s.addText(d.title, {
      x: 0.9, y: 1.9, w: SLIDE_W - 1.8, h: 1.4,
      fontFace: FONT, fontSize: 40, bold: true, color: TITLE_COLOR, valign: "bottom", margin: 0,
    });
    s.addShape("rect", { x: 0.9, y: 3.4, w: 2.2, h: 0.06, fill: { color: ACCENT }, line: { color: ACCENT, width: 0 } });
    s.addText(d.summary, {
      x: 0.9, y: 3.7, w: SLIDE_W - 1.8, h: 2.8,
      fontFace: FONT, fontSize: d.summary.length > 400 ? 16 : 20, color: BODY_COLOR, valign: "top", margin: 0,
    });
    addNumber(s);
  }

  // 2. Requirements and use cases
  listSlides(pres, "Requirements and use cases", [...section("Requirements", d.requirements), ...section("Use cases", d.useCases)]);

  // 3. Architecture diagram: fit inside margins, centred, title as small caption
  {
    const s = pres.addSlide();
    s.background = { color: "FFFFFF" };
    s.addText(d.title, {
      x: 0.5, y: 0.2, w: SLIDE_W - 1, h: 0.4,
      fontFace: FONT, fontSize: 14, color: BODY_COLOR, valign: "middle", margin: 0,
    });
    const areaX = 0.5, areaY = 0.75, areaW = SLIDE_W - 1, areaH = SLIDE_H - 0.75 - 0.6;
    const scale = Math.min(areaW / pw, areaH / ph);
    const w = pw * scale, h = ph * scale;
    s.addImage({ data: "image/png;base64," + png.toString("base64"), x: areaX + (areaW - w) / 2, y: areaY + (areaH - h) / 2, w, h, altText: `Architecture diagram: ${d.title}` });
    addNumber(s);
  }

  // 4+. Component walkthrough
  {
    const order = new Map(d.nodes.map((n, i) => [n.id, i]));
    const num = (id: string) => numbering[id] ?? Number.MAX_SAFE_INTEGER;
    const nodes = [...d.nodes].sort((a, b) => num(a.id) - num(b.id) || order.get(a.id)! - order.get(b.id)!);
    const entries: Entry[] = nodes.map((n, i) => ({
      lead: `${numbering[n.id] ?? i + 1}. ${n.label}`,
      text: n.note ? ` — ${n.note}` : "",
    }));
    listSlides(pres, "Component walkthrough", entries, { bullets: false, maxItems: MAX_WALKTHROUGH });
  }

  // Security and compliance
  listSlides(pres, "Security and compliance", bullets(d.securityNotes));

  // Cost and risks: two headed columns, paired page by page
  if (d.costNotes.length || d.risks.length) {
    const cols = [
      { heading: "Cost", items: d.costNotes },
      { heading: "Risks", items: d.risks },
    ].filter((c) => c.items.length);
    const paged = cols.map((c) => paginate(bullets(c.items), CHARS_PER_LINE_COLUMN));
    const n = Math.max(...paged.map((p) => p.length));
    const colW = (SLIDE_W - 2 * MARGIN_X - 0.5) / 2;
    for (let i = 0; i < n; i++) {
      const s = newSlide(pres, "Cost and risks", i > 0);
      cols.forEach((c, ci) => {
        const x = MARGIN_X + ci * (colW + 0.5);
        s.addText(c.heading, { x, y: BODY_Y, w: colW, h: 0.4, fontFace: FONT, fontSize: 20, bold: true, color: ACCENT, margin: 0 });
        const page = paged[ci][i];
        if (page) s.addText(paragraphs(page, true), { x, y: BODY_Y + 0.55, w: colW, h: BODY_H - 0.55, valign: "top", margin: 0 });
      });
    }
  }

  // Assumptions and open questions
  listSlides(pres, "Assumptions and open questions", [...section("Assumptions", d.assumptions), ...section("Open questions", d.openQuestions)]);

  // Next steps: plain derivation from open questions and risks, max 6 bullets
  const steps = [...d.openQuestions.map((q) => `Resolve: ${q}`), ...d.risks.map((r) => `Mitigate: ${r}`)].slice(0, 6);
  listSlides(pres, "Next steps", bullets(steps));

  const out = (await pres.write({ outputType: "nodebuffer" })) as Buffer | Uint8Array;
  return Buffer.from(out);
}
