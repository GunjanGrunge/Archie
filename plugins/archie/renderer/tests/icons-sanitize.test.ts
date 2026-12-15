import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { XMLValidator } from "fast-xml-parser";
import { buildCatalog, defaultAliasesPath } from "../src/icons/catalog.js";
import { embedIcon } from "../src/svg.js";
import { sanitizeSvg } from "../src/export/html.js";

const here = dirname(fileURLToPath(import.meta.url));
const CACHE = resolve(here, "../../../../../.superpowers/sdd/2026-12-09-solution-architecture-plugin/icon-cache");

const countTags = (s: string) => (s.match(/<[A-Za-z][^\s>\/]*/g) ?? []).length;
const countRules = (s: string) =>
  [...s.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].reduce((n, m) => n + (m[1].match(/\{/g) ?? []).length, 0);

describe.runIf(existsSync(CACHE))("real icon pack through embedIcon + sanitizeSvg", () => {
  it("loses no element and no style rule for any icon, and output is well-formed and idempotent", () => {
    const cat = buildCatalog(CACHE, defaultAliasesPath());
    const lossy: string[] = [];
    const malformed: string[] = [];
    const unmatchedIcons: string[] = [];
    const unprefixed: string[] = [];
    let n = 0;
    for (const e of cat.list()) {
      const raw = cat.svg(e.id);
      const embedded = embedIcon(raw, "i0-", 0, 0, 56);
      if (!embedded) continue;
      n++;
      const out = sanitizeSvg(embedded);
      if (countTags(out) !== countTags(embedded) || countRules(out) !== countRules(embedded)) {
        lossy.push(`${e.id}: tags ${countTags(embedded)}->${countTags(out)} rules ${countRules(embedded)}->${countRules(out)}`);
      }
      if (XMLValidator.validate(out) !== true) malformed.push(e.id);
      expect(sanitizeSvg(out)).toBe(out);
      // every class selector kept in a rule must still match a class on some element of the same icon
      const unmatched = (markup: string, pfx: string) => {
        const classes = new Set([...markup.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)));
        const sel = [...markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].flatMap((m) => [...m[1].matchAll(/\.([A-Za-z0-9_-]+)/g)].map((x) => x[1]));
        return sel.filter((c) => !classes.has(c) && !pfx).length + sel.filter((c) => pfx && !classes.has(c)).length;
      };
      if (unmatched(out, "i0-") > unmatched(raw, "")) unmatchedIcons.push(e.id);
      if (/<style\b[^>]*>[\s\S]*?<\/style>/.test(out) && /(^|[\s>}{,])[.#](?!i0-)[A-Za-z]/.test([...out.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1].replace(/\{[^}]*\}/g, "{}")).join("\n"))) unprefixed.push(e.id);
    }
    console.log(`icons checked: ${n}, lossy: ${lossy.length}, malformed: ${malformed.length}, unmatched: ${unmatchedIcons.length}, unprefixed: ${unprefixed.length}`);
    expect(lossy.slice(0, 5)).toEqual([]);
    expect(malformed.slice(0, 5)).toEqual([]);
    expect(unmatchedIcons.slice(0, 5)).toEqual([]);
    expect(unprefixed.slice(0, 5)).toEqual([]);
  });
});
