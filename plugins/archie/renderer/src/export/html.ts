import { createHash } from "node:crypto";
import type { Diagram } from "../schema.js";
import { sanitizeSvg } from "./sanitize.js";

export { sanitizeSvg };

function esc(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
var nodes=[].slice.call(document.querySelectorAll('.diagram [data-node]')).filter(function(n){var p=n.parentNode;return !(p&&p.closest&&p.closest('[data-node]'))});
var notes=[].slice.call(document.querySelectorAll('aside.panel li[data-note]'));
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
  var nt=find(notes,'data-note',id).querySelector('.lbl');if(nt)n.setAttribute('aria-label',nt.textContent);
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

/**
 * Assumptions that only record a missing vendor icon (`no official icon: <name>`, `approximate icon: <service> shown with <icon label>`) read as plain English on
 * the client-facing pages. diagram.json keeps the original text.
 */
export function displayAssumption(text: string): string {
  const a = text.match(/^\s*approximate icon\s*:\s*([\s\S]+?)\s+shown with\s+([\s\S]*?)\s*$/i);
  if (a) {
    const service = a[1].trim();
    const icon = a[2].replace(/[.;]+$/, "").trim();
    if (service && icon) return `${service} is shown with a similar icon (${icon}) because no exact official icon exists.`;
  }
  const m = text.match(/^\s*no official icon\s*:\s*([\s\S]*?)\s*$/i);
  if (!m || !m[1]) return text;
  const name = m[1].replace(/[.;]+$/, "").trim();
  return name ? `A neutral shape is used for ${name} because no official icon exists.` : text;
}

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
            `<li data-note="${esc(n.id)}">${num === undefined ? "" : `<span class="num">${esc(String(num))}</span>`}<span><span class="lbl">${esc(n.label)}</span>` +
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
    list("Assumptions", d.assumptions.map(displayAssumption)) +
    list("Risks", d.risks) +
    list("Open questions", d.openQuestions);

  // One inline script, allowed by its hash; nothing external, no inline event handlers.
  const scriptHash = createHash("sha256").update(SCRIPT, "utf8").digest("base64");
  const csp = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'`;
  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>${esc(d.title)}</title>\n<style>${CSS}</style>\n</head>\n<body>\n` +
    `<header class="top"><h1>${esc(d.title)}</h1></header>\n` +
    `<main class="layout">\n<div class="diagram">${sanitizeSvg(svg)}</div>\n` +
    `<aside class="panel" aria-label="Diagram details">${panel}</aside>\n</main>\n` +
    `<script>${SCRIPT}</script>\n</body>\n</html>\n`
  );
}
