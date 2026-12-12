import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeSvg, sanitizeIcon } from "../src/export/sanitize.js";
import * as prev from "./helpers/sanitize-prev.js";

// Linear-time tag scanning: differential test against the previous implementation (tests/helpers/
// sanitize-prev.ts is the sanitiser as of commit 5138ecb) and adversarial budgets.
// SANITIZE_PREV=1 runs the budget tests against the previous implementation (to show they fail there).
const impl = process.env.SANITIZE_PREV ? prev.sanitizeSvg : sanitizeSvg;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FRAGMENTS = [
  "<", ">", "<g ", "<g", "</g>", "</", "<svg>", "</svg>", "<rect ", "<path d=", 'a="', "a='", '"', "'", "=", "/", "/>",
  "&lt;", "&amp;", " ", "  ", "\n", "x", "a=1", "b", "<!--", "-->", "<![CDATA[", "]]>", "<?", "<!", "<title>", "</title>",
  '<g a=">">', "<g a='>'>", '<g a="<g a=">', "<script>", "</script>", "<style>", "</style>", "id=", 'class="c"', "href=#a", "data-node=",
];

describe("tag scanning is equivalent to the previous implementation", () => {
  it("is byte-identical on 6000 seeded random inputs (late > inside quotes, unterminated quotes, ...)", () => {
    const r = rng(12345);
    for (let n = 0; n < 6000; n++) {
      const len = 1 + Math.floor(r() * 24);
      let s = r() < 0.5 ? "<svg>" : "";
      for (let k = 0; k < len; k++) s += FRAGMENTS[Math.floor(r() * FRAGMENTS.length)];
      expect(sanitizeSvg(s), JSON.stringify(s)).toBe(prev.sanitizeSvg(s));
      if (n % 5 === 0) expect(sanitizeIcon(s, "p-")).toEqual(prev.sanitizeIcon(s, "p-"));
    }
  });

  it("is byte-identical on every real-icon fixture file", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".svg")) files.push(p);
      }
    };
    walk(join(here, "fixtures", "packs"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const t = readFileSync(f, "utf8");
      expect(sanitizeSvg(t), f).toBe(prev.sanitizeSvg(t));
      expect(sanitizeIcon(t, "p-"), f).toEqual(prev.sanitizeIcon(t, "p-"));
    }
  });
});

describe("tag scanning work is linear on adversarial input", () => {
  const cases: Array<[string, () => string]> = [
    ["40000 x '<g ' + late quoted >", () => "<g ".repeat(40000) + 'a=">'],
    ["40000 x '<g a=1 ' + late quoted >", () => "<g a=1 ".repeat(40000) + 'b=">'],
    ["same with single quotes", () => "<g a=1 ".repeat(40000) + "b='>"],
    ["'<' inside quoted values", () => '<g a="<g " '.repeat(30000) + 'b=">'],
    ["50000 unterminated quoted values + late >", () => '<g a="'.repeat(50000) + ">"],
    ["30000 nested + 30000 stray end tags", () => "<svg>" + "<g>".repeat(30000) + "</rect>".repeat(30000)],
    ["1 MB of attributes", () => "<svg " + 'a="1" '.repeat(175000) + ">"],
    ["1 MB of unterminated unquoted junk", () => "<svg " + "a=1 ".repeat(250000)],
  ];
  it.each(cases)("%s completes in under 2 s", (_name, make) => {
    const input = make();
    const t = Date.now();
    const out = impl(input);
    const ms = Date.now() - t;
    if (process.env.SANITIZE_TIMES) console.log(`TIME ${_name}: ${ms} ms`);
    expect(ms).toBeLessThan(2000);
    expect(typeof out).toBe("string");
  });

  it("keeps idempotence and balanced output on a late-> input", () => {
    const once = sanitizeSvg("<svg>" + "<g a=1 ".repeat(2000) + 'b=">');
    expect(sanitizeSvg(once)).toBe(once);
    expect((once.match(/<g[ >]/g) ?? []).length).toBe((once.match(/<\/g>/g) ?? []).length);
  });
});
