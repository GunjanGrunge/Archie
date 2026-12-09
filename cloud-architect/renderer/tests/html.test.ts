import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import { toHtml } from "../src/export/html.js";
import { renderSvg } from "../src/svg.js";
import { layoutDiagram } from "../src/layout.js";
import type { IconCatalog, IconEntry } from "../src/icons/catalog.js";
import type { Diagram } from "../src/schema.js";

const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 18 18">' +
  '<defs><linearGradient id="a"><stop offset="0" stop-color="#123456"/></linearGradient></defs>' +
  '<path fill="url(#a)" d="M1 1L17 1L9 17z"/><use xlink:href="#a"/></svg>';

function catalog(): IconCatalog {
  const entry = (id: string): IconEntry => ({ id, provider: "azure", label: id, file: id });
  return {
    resolve: (k) => (k === "azure.a" ? entry(k) : undefined),
    has: (id) => id === "azure.a",
    svg: () => ICON,
    list: () => [entry("azure.a")],
  };
}

function diagram(over: Partial<Diagram> = {}): Diagram {
  return {
    schemaVersion: 1,
    title: "Orders & <Platform>",
    summary: "Handles orders.",
    requirements: ["Low latency"],
    useCases: ["Place an order"],
    nodes: [
      { id: "n1", label: "Alpha", icon: "azure.a", note: "Front door note" },
      { id: "n2", label: "Beta", icon: "azure.a" },
      { id: "n3", label: "Gamma", icon: "azure.a", note: "Third note" },
    ],
    groups: [{ id: "g1", label: "Net", provider: "azure", kind: "vnet", children: ["n1", "n2", "n3"] }],
    edges: [{ id: "e1", from: "n1", to: "n2", label: "calls", style: "solid" } as Diagram["edges"][number]],
    assumptions: ["Assume ASSUMPTION-ONE"],
    risks: ["Risk RISK-ONE"],
    openQuestions: ["Question QUESTION-ONE?"],
    securityNotes: ["Sec SEC-ONE"],
    costNotes: ["Cost COST-ONE"],
    ...over,
  };
}

async function build(d: Diagram) {
  const l = await layoutDiagram(d);
  const { svg } = renderSvg(d, l, catalog(), { showNumbers: true });
  return { l, svg, html: toHtml(d, svg, l.numbering) };
}

describe("toHtml", () => {
  it("is a self-contained document with no external resource references", async () => {
    const { html } = await build(diagram());
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('name="viewport"');
    expect(html).toContain("<title>Orders &amp; &lt;Platform&gt;</title>");
    expect(html).not.toMatch(/\b(?:src|href|action|poster)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/url\(\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/<link\b/i);
  });

  it("lists all panel sections and texts, and omits empty ones", async () => {
    const { html } = await build(diagram());
    for (const t of ["Handles orders.", "Low latency", "Place an order", "SEC-ONE", "COST-ONE", "ASSUMPTION-ONE", "RISK-ONE", "QUESTION-ONE"])
      expect(html).toContain(t);
    const { html: h2 } = await build(diagram({ risks: [], costNotes: [], summary: "" }));
    expect(h2).not.toContain("RISK-ONE");
    expect(h2).not.toMatch(/>\s*Risks\s*</);
    expect(h2).not.toMatch(/>\s*Cost notes\s*</);
    expect(h2).toMatch(/>\s*Assumptions\s*</);
  });

  it("numbers notes to match the numbering map, in numbering order, including nodes without notes", async () => {
    const d = diagram();
    const { l, html } = await build(d);
    for (const n of d.nodes) {
      const num = l.numbering[n.id];
      const m = html.match(new RegExp(`<li[^>]*data-note="${n.id}"[^>]*>([\\s\\S]*?)</li>`));
      expect(m, n.id).toBeTruthy();
      expect(m![1]).toContain(`>${num}<`);
      expect(m![1]).toContain(n.label);
      if (n.note) expect(m![1]).toContain(n.note);
    }
    const order = [...html.matchAll(/<li[^>]*data-note="([^"]+)"/g)].map((m) => m[1]);
    const expected = Object.entries(l.numbering)
      .sort((a, b) => a[1] - b[1])
      .map(([id]) => id);
    expect(order).toEqual(expected);
  });

  it("keeps data-node hooks, includes keyboard/hover script and print/reduced-motion CSS", async () => {
    const { html } = await build(diagram());
    expect(html).toContain('data-node="n1"');
    expect(html).toContain("<script>");
    expect(html).toContain("prefers-reduced-motion");
    expect(html).toContain("@media print");
    expect(html).toContain("focus-visible");
    expect(html).toContain("scrollIntoView");
  });

  it("escapes all diagram text", async () => {
    const evil = "<script>alert(1)</script>";
    const evil2 = '"><img src=x onerror=y>';
    const d = diagram({
      title: evil,
      summary: evil2,
      requirements: [evil],
      useCases: [evil2],
      assumptions: [evil],
      risks: [evil2],
      openQuestions: [evil],
      securityNotes: [evil2],
      costNotes: [evil],
      nodes: [
        { id: "n1", label: evil, icon: "azure.a", note: evil2 },
        { id: "n2", label: evil2, icon: "azure.a", note: evil },
      ],
      groups: [{ id: "g1", label: "Net", provider: "azure", kind: "vnet", children: ["n1", "n2"] }],
      edges: [],
    });
    const { html } = await build(d);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('"><img');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html.match(/<script\b/gi)!.length).toBe(1); // only ours
  });

  it("sanitises a hostile SVG but keeps benign references", () => {
    const hostile =
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" onload="x()">' +
      "<script>alert(1)</script><SCRIPT type='x'>alert(2)</SCRIPT>" +
      "<foreignObject><div>hi</div></foreignObject>" +
      '<defs><linearGradient id="i0-a"/><style>@import url(https://evil.example/a.css);.c{fill:url(#i0-a);background:url(https://evil.example/b.png)}</style></defs>' +
      '<a xlink:href="javascript:alert(1)"><text>x</text></a>' +
      '<a href=" JaVa&#x73;cript:alert(3)"><text>y</text></a>' +
      '<image href="https://evil.example/x.png" width="1"/>' +
      '<image xlink:href="data:image/png;base64,AAAA" width="1"/>' +
      '<animate attributeName="href" values="javascript:alert(4)"/>' +
      "<g data-node=\"n1\" onclick='x()' onmouseover = x()><use xlink:href=\"#i0-a\"/><rect fill=\"url(#i0-a)\" href=\"#i0-a\"/></g>" +
      "</svg>";
    const html = toHtml(diagram(), hostile, { n1: 1, n2: 2, n3: 3 });
    const svg = html.slice(html.indexOf("<svg"), html.indexOf("</svg>") + 6);
    expect(svg).not.toMatch(/alert\(/);
    expect(svg).not.toMatch(/<script/i);
    expect(svg).not.toMatch(/foreignObject/i);
    expect(svg).not.toMatch(/\son\w+\s*=/i);
    expect(svg).not.toMatch(/javascript\s*:/i);
    expect(svg).not.toContain("evil.example");
    expect(svg).not.toContain("data:image");
    expect(svg).not.toMatch(/<animate/i);
    expect(svg).not.toMatch(/@import/i);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('data-node="n1"');
    expect(svg).toContain('xlink:href="#i0-a"');
    expect(svg).toContain('href="#i0-a"');
    expect(svg).toContain("fill:url(#i0-a)");
    expect(svg).toContain('fill="url(#i0-a)"');
    expect(svg).toContain('viewBox="0 0 10 10"');
    expect(html.match(/<script\b/gi)!.length).toBe(1);
  });

  it("leaves a real rendered SVG intact", async () => {
    const { svg, html } = await build(diagram());
    const out = html.slice(html.indexOf("<svg"), html.lastIndexOf("</svg>") + 6);
    expect(out).toBe(svg.slice(svg.indexOf("<svg")));
  });

  it.runIf(process.env.WRITE_SAMPLES === "1")("writes a sample", async () => {
    const { html } = await build(diagram());
    writeFileSync("../../.superpowers/sdd/2026-12-09-solution-architecture-plugin/task-7-sample.html", html);
  });
});
