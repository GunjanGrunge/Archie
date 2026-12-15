import { describe, it, expect } from "vitest";
import * as parse5 from "parse5";
import { toHtml, sanitizeSvg } from "../src/export/html.js";
import { renderSvg } from "../src/svg.js";
import { layoutDiagram } from "../src/layout.js";
import type { IconCatalog, IconEntry } from "../src/icons/catalog.js";
import type { Diagram } from "../src/schema.js";

const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path fill="#123456" d="M1 1L17 1L9 17z"/></svg>';

const catalog: IconCatalog = {
  resolve: (k) => (k === "azure.a" ? ({ id: k, provider: "azure", label: k, file: k } as IconEntry) : undefined),
  has: (id) => id === "azure.a",
  svg: () => ICON,
  list: () => [],
};

function diagram(ids: string[]): Diagram {
  return {
    schemaVersion: 1,
    title: "Hooks",
    summary: "",
    requirements: [],
    useCases: [],
    nodes: ids.map((id) => ({ id, label: `L ${id}`, icon: "azure.a", note: `note ${id}` })),
    groups: [{ id: "grp//a", label: "Net", provider: "azure", kind: "vnet", children: ids }],
    edges: [{ id: "edge:data:1", from: ids[0], to: ids[1], label: "calls", style: "solid" } as Diagram["edges"][number]],
    assumptions: [],
    risks: [],
    openQuestions: [],
    securityNotes: [],
    costNotes: [],
  };
}

describe("sanitiser keeps inert hook attributes whose values look like URLs", () => {
  it("data-node / data-group / data-edge / data-note survive for ids containing // or data:", async () => {
    const d = diagram(["api//v1", "metadata:store"]);
    const l = await layoutDiagram(d);
    const { svg } = renderSvg(d, l, catalog, { showNumbers: true });
    const html = toHtml(d, svg, l.numbering);
    for (const id of ["api//v1", "metadata:store"]) {
      expect(html).toContain(`data-node="${id}"`);
      expect(html).toContain(`data-note="${id}"`);
    }
    expect(html).toContain('data-group="grp//a"');
    expect(html).toContain('data-edge="edge:data:1"');
    // the page script wires highlight through these attributes; they must pair up in the parsed DOM
    const doc = parse5.parse(html) as unknown as { childNodes: any[] };
    const found = { node: new Set<string>(), note: new Set<string>() };
    const walk = (n: any) => {
      for (const a of n.attrs ?? []) {
        if (a.name === "data-node") found.node.add(a.value);
        if (a.name === "data-note") found.note.add(a.value);
      }
      (n.childNodes ?? []).forEach(walk);
    };
    walk(doc);
    for (const id of ["api//v1", "metadata:store"]) {
      expect(found.node.has(id)).toBe(true);
      expect(found.note.has(id)).toBe(true);
    }
  });

  it("still drops URL-bearing values on attributes that can load resources", () => {
    const out = sanitizeSvg(
      '<svg><g data-x="http://a" aria-label="//b" id="a//b" class="c//d" fill="url(http://e/f)" stroke="data:x" ' +
        'style="fill:url(//e)" filter="url(//e)" clip-path="url(//e)" mask="url(data:x)" marker-end="url(//e)" href="//e"><rect x="//1" width="data:2"/></g></svg>',
    );
    expect(out).toContain('data-x="http://a"');
    expect(out).toContain('aria-label="//b"');
    expect(out).toContain('id="a//b"');
    for (const bad of ["fill=", "stroke=", "style=", "filter=", "clip-path=", "mask=", "marker-end=", "href=", ' x="', "width="]) {
      expect(out, bad).not.toContain(bad);
    }
  });
});

describe("sanitiser work is bounded on adversarial input", () => {
  const time = (f: () => void) => {
    const t = Date.now();
    f();
    return Date.now() - t;
  };

  it("120 KB of unterminated '<g ' tags completes quickly", () => {
    const input = "<svg>" + "<g ".repeat(40000);
    let out = "";
    expect(time(() => (out = sanitizeSvg(input)))).toBeLessThan(2000);
    expect(out).not.toMatch(/<g[ >]/);
  });

  it("30000 nested <g> plus 30000 stray end tags completes quickly", () => {
    const input = "<svg>" + "<g>".repeat(30000) + "</rect>".repeat(30000);
    let out = "";
    expect(time(() => (out = sanitizeSvg(input)))).toBeLessThan(2000);
    expect(out.startsWith("<svg><g>")).toBe(true);
    expect(out).not.toContain("</rect>");
  });

  it("output for normal-size input is unchanged", () => {
    expect(sanitizeSvg('<svg><g id="a"><rect x="1"/></g></rect></svg>')).toBe('<svg><g id="a"><rect x="1"/></g></svg>');
    expect(sanitizeSvg("<svg><g><title>a</title></g><g")).toBe("<svg><g><title>a</title></g>&lt;g</svg>");
    expect(sanitizeSvg("<svg><rect/><</svg>")).toBe("<svg><rect/>&lt;</svg>");
  });
});
