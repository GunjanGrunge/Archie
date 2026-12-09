import type { Diagram } from "../schema.js";

function esc(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* ---------------------------- SVG sanitiser ---------------------------- */

/** Decode numeric character references and strip whitespace/control chars, to spot obfuscated schemes. */
function normaliseValue(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 10), 0x10ffff)))
    .replace(/&(?:tab|newline|colon);/gi, (m) => (/colon/i.test(m) ? ":" : ""))
    .replace(/[\s\u0000-\u001f]+/g, "")
    .toLowerCase();
}

const DANGEROUS_ELEMENTS = ["script", "foreignObject", "iframe", "object", "embed"];
const ANIMATION_TAGS = /^(?:animate|animateTransform|animateMotion|set)$/i;

function cleanCss(css: string): string {
  return css
    .replace(/@import[^;{]*;?/gi, "")
    .replace(/url\(\s*(["']?)\s*(?!#)[^)]*\)/gi, "url(about:blank)")
    .replace(/expression\s*\(/gi, "blocked(");
}

const TAG_RE = /<(\/?)([A-Za-z][^\s>\/]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTR_RE = /([^\s"'=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;

function cleanAttrs(raw: string): string {
  const selfClose = /\/\s*$/.test(raw);
  const body = selfClose ? raw.replace(/\/\s*$/, "") : raw;
  let out = "";
  for (const m of body.matchAll(ATTR_RE)) {
    const name = m[1];
    const hasValue = m[2] !== undefined || m[3] !== undefined || m[4] !== undefined;
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    const lname = name.toLowerCase();
    if (lname.startsWith("on")) continue;
    if (lname === "href" || lname === "xlink:href") {
      if (!/^#[^\s]*$/.test(value.trim())) continue;
    }
    if (lname === "attributename" && /^(?:xlink:)?href$/i.test(value.trim())) continue;
    const norm = normaliseValue(value);
    if (norm.includes("javascript:") || norm.includes("vbscript:")) continue;
    let v = value;
    if (lname === "style") v = cleanCss(v);
    else if (/url\(\s*["']?\s*(?!#)/i.test(v)) v = cleanCss(v);
    out += hasValue ? ` ${name}="${v.replace(/"/g, "&quot;")}"` : ` ${name}`;
  }
  return out + (selfClose ? "/" : "");
}

/**
 * Sanitise untrusted SVG markup (vendor icons are embedded verbatim by the renderer).
 * Removes script/foreignObject/iframe/object/embed and animation elements, `on*` attributes,
 * non-fragment href/xlink:href, external or javascript: references. Limits: this is a targeted
 * allow-the-benign filter over a trusted-shape SVG, not a full HTML5 parser; markup that is not
 * well-formed XML is not expected here.
 */
export function sanitizeSvg(svg: string): string {
  let s = svg.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, t) => esc(t));
  for (const tag of DANGEROUS_ELEMENTS) {
    s = s
      .replace(new RegExp(`<${tag}\\b[^>]*?/>`, "gi"), "")
      .replace(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}\\s*>`, "gi"), "")
      .replace(new RegExp(`</?${tag}\\b[^>]*>`, "gi"), "");
  }
  // <style> contents first (they are raw text, not tags)
  s = s.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_, a, css, b) => a + cleanCss(css) + b);
  // drop animation elements, which can set href/on* at runtime
  s = s.replace(/<(animate|animateTransform|animateMotion|set)\b[\s\S]*?(?:\/>|<\/\1\s*>)/gi, "");
  s = s.replace(TAG_RE, (m, close, name, attrs) => {
    if (ANIMATION_TAGS.test(name)) return "";
    if (close) return `</${name}>`;
    return `<${name}${cleanAttrs(attrs)}>`;
  });
  return s.replace(/javascript\s*:/gi, "blocked:");
}

/* ------------------------------- HTML ---------------------------------- */

const CSS = `
:root{--bg:#f5f6f8;--panel:#fff;--ink:#1f2933;--muted:#5b6673;--line:#d9dde3;--accent:#2f5d8a;--hi:#fff4c2;--hi-line:#c08a00}
@media (prefers-color-scheme:dark){:root{--bg:#171a1f;--panel:#1f2329;--ink:#e6e9ed;--muted:#9aa5b1;--line:#343a42;--accent:#7fb0e0;--hi:#4a3f12;--hi-line:#e0b030}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 "Segoe UI",Helvetica,Arial,sans-serif}
header.top{padding:16px 24px;border-bottom:1px solid var(--line);background:var(--panel)}
header.top h1{margin:0;font-size:22px}
.layout{display:flex;align-items:flex-start;gap:16px;padding:16px}
.diagram{flex:1 1 60%;min-width:0;background:#fff;border:1px solid var(--line);border-radius:8px;padding:8px;overflow:auto}
.diagram svg{display:block;width:100%;height:auto;max-width:100%}
.panel{flex:0 0 380px;max-width:100%;max-height:calc(100vh - 32px);overflow:auto;position:sticky;top:16px;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:4px 16px 16px}
.panel h2{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:18px 0 6px}
.panel p{margin:0 0 6px}
.panel ul,.panel ol{margin:0;padding-left:20px}
.panel li{margin:3px 0}
ol.notes{list-style:none;padding:0}
ol.notes li{display:flex;gap:8px;padding:6px 8px;border:1px solid transparent;border-radius:6px;cursor:pointer}
ol.notes .num{flex:0 0 22px;height:22px;border-radius:50%;background:var(--accent);color:#fff;font-size:12px;font-weight:600;text-align:center;line-height:22px}
ol.notes .lbl{font-weight:600;display:block}
ol.notes .txt{color:var(--muted)}
ol.notes li.ca-active{background:var(--hi);border-color:var(--hi-line)}
ol.notes li:focus-visible,[data-node]:focus-visible{outline:3px solid var(--hi-line);outline-offset:2px}
[data-node]{cursor:pointer}
[data-node].ca-active{filter:drop-shadow(0 0 4px #e0a800) drop-shadow(0 0 2px #e0a800)}
@media (prefers-reduced-motion:no-preference){ol.notes li,[data-node]{transition:background .15s,filter .15s}}
@media (max-width:900px){.layout{flex-direction:column}.panel{flex-basis:auto;width:100%;position:static;max-height:none}}
@media print{
body{background:#fff;color:#000;font-size:11pt}
.layout{display:block;padding:0}
.diagram{border:0;overflow:visible;padding:0}
.panel{position:static;max-height:none;overflow:visible;border:0;width:100%;margin-top:12px;break-before:page}
ol.notes li.ca-active{background:none;border-color:transparent}
[data-node].ca-active{filter:none}
}
`;

const SCRIPT = `
(function(){
var nodes=[].slice.call(document.querySelectorAll('[data-node]'));
var notes=[].slice.call(document.querySelectorAll('[data-note]'));
function clear(){nodes.concat(notes).forEach(function(e){e.classList.remove('ca-active')})}
function mark(id,on){
  nodes.concat(notes).forEach(function(e){
    if((e.getAttribute('data-node')||e.getAttribute('data-note'))===id)e.classList[on?'add':'remove']('ca-active');
  });
}
function find(list,attr,id){for(var i=0;i<list.length;i++)if(list[i].getAttribute(attr)===id)return list[i]}
function activate(id,scroll){
  clear();mark(id,true);
  if(scroll){
    var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var t=find(notes,'data-note',id);
    if(t)t.scrollIntoView({block:'nearest',behavior:reduce?'auto':'smooth'});
  }
}
nodes.forEach(function(n){
  var id=n.getAttribute('data-node');
  if(!find(notes,'data-note',id))return;
  n.setAttribute('tabindex','0');n.setAttribute('role','button');
  var ln=n.querySelector('text');if(ln)n.setAttribute('aria-label',ln.textContent);
  n.addEventListener('mouseenter',function(){activate(id,false)});
  n.addEventListener('mouseleave',clear);
  n.addEventListener('focus',function(){activate(id,false)});
  n.addEventListener('blur',clear);
  n.addEventListener('click',function(){activate(id,true)});
  n.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();activate(id,true)}});
});
notes.forEach(function(li){
  var id=li.getAttribute('data-note');
  li.setAttribute('tabindex','0');
  function show(scroll){activate(id,false);var n=find(nodes,'data-node',id);if(n&&scroll){var r=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;n.scrollIntoView({block:'nearest',inline:'nearest',behavior:r?'auto':'smooth'})}}
  li.addEventListener('mouseenter',function(){show(false)});
  li.addEventListener('mouseleave',clear);
  li.addEventListener('focus',function(){show(false)});
  li.addEventListener('blur',clear);
  li.addEventListener('click',function(){show(true)});
  li.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();show(true)}});
});
})();
`;

function list(title: string, items: string[]): string {
  if (!items.length) return "";
  return `<section><h2>${esc(title)}</h2><ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul></section>`;
}

export function toHtml(d: Diagram, svg: string, numbering: Record<string, number>): string {
  const numbered = d.nodes
    .map((n, i) => ({ n, i, num: numbering[n.id] }))
    .sort((a, b) => {
      const an = a.num ?? Infinity;
      const bn = b.num ?? Infinity;
      return an === bn ? a.i - b.i : an - bn;
    });

  const notes = numbered.length
    ? `<section><h2>Components</h2><ol class="notes">${numbered
        .map(
          ({ n, num }) =>
            `<li data-note="${esc(n.id)}"><span class="num">${num ?? ""}</span><span><span class="lbl">${esc(n.label)}</span>` +
            (n.note ? `<span class="txt">${esc(n.note)}</span>` : "") +
            `</span></li>`,
        )
        .join("")}</ol></section>`
    : "";

  const summary = d.summary ? `<section><h2>Summary</h2><p>${esc(d.summary)}</p></section>` : "";

  const panel =
    summary +
    list("Requirements", d.requirements) +
    list("Use cases", d.useCases) +
    notes +
    list("Security notes", d.securityNotes) +
    list("Cost notes", d.costNotes) +
    list("Assumptions", d.assumptions) +
    list("Risks", d.risks) +
    list("Open questions", d.openQuestions);

  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>${esc(d.title)}</title>\n<style>${CSS}</style>\n</head>\n<body>\n` +
    `<header class="top"><h1>${esc(d.title)}</h1></header>\n` +
    `<main class="layout">\n<div class="diagram">${sanitizeSvg(svg)}</div>\n` +
    `<aside class="panel" aria-label="Diagram details">${panel}</aside>\n</main>\n` +
    `<script>${SCRIPT}</script>\n</body>\n</html>\n`
  );
}
