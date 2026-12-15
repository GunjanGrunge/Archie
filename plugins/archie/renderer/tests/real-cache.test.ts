import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isCompleteCache, realIconCache } from "./helpers/real-cache.js";

const dirs: string[] = [];
function cache(providers: string[], empty: string[] = []): string {
  const d = mkdtempSync(join(tmpdir(), "archie-real-cache-"));
  dirs.push(d);
  for (const p of providers) {
    mkdirSync(join(d, p));
    if (!empty.includes(p)) writeFileSync(join(d, p, "x.svg"), "<svg/>");
  }
  return d;
}
const none = join(tmpdir(), "archie-real-cache-does-not-exist");

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("realIconCache helper", () => {
  it("the env variable wins over the default and the maintainer folder", () => {
    const a = cache(["azure", "aws", "gcp"]);
    const b = cache(["azure", "aws", "gcp"]);
    const c = cache(["azure", "aws", "gcp"]);
    expect(realIconCache({ env: { ARCHIE_REAL_ICON_CACHE: a }, defaultDir: b, maintainerDir: c })).toBe(a);
  });

  it("falls back to the default dir, then to the maintainer folder", () => {
    const b = cache(["azure", "aws", "gcp"]);
    const c = cache(["azure", "aws", "gcp"]);
    expect(realIconCache({ env: {}, defaultDir: b, maintainerDir: c })).toBe(b);
    expect(realIconCache({ env: {}, defaultDir: none, maintainerDir: c })).toBe(c);
  });

  it("rejects a partial cache: a missing or empty provider", () => {
    const missing = cache(["azure", "aws"]);
    const empty = cache(["azure", "aws", "gcp"], ["gcp"]);
    expect(isCompleteCache(missing)).toBe(false);
    expect(isCompleteCache(empty)).toBe(false);
    expect(realIconCache({ env: { ARCHIE_REAL_ICON_CACHE: missing }, defaultDir: empty, maintainerDir: none })).toBeUndefined();
  });

  it("a partial env candidate does not hide a complete later one", () => {
    const partial = cache(["azure"]);
    const full = cache(["azure", "aws", "gcp"]);
    expect(realIconCache({ env: { ARCHIE_REAL_ICON_CACHE: partial }, defaultDir: full, maintainerDir: none })).toBe(full);
  });

  it("returns undefined when nothing is installed, and ARCHIE_REAL_ICON_CACHE=none disables every candidate", () => {
    expect(realIconCache({ env: {}, defaultDir: none, maintainerDir: none })).toBeUndefined();
    const full = cache(["azure", "aws", "gcp"]);
    expect(realIconCache({ env: { ARCHIE_REAL_ICON_CACHE: "none" }, defaultDir: full, maintainerDir: full })).toBeUndefined();
  });
});
