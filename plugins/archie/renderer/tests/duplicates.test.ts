import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { mkdtempSync, existsSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.js";
import { duplicateNodeIconLabels } from "../src/duplicates.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

const here = dirname(fileURLToPath(import.meta.url));
const n = (id: string, label: string, icon = "aws.waf") => ({ id, label, icon });

describe("duplicateNodeIconLabels", () => {
  it("flags the two WAF nodes of the AWS real-run fixture", () => {
    const d = JSON.parse(readFileSync(join(here, "fixtures", "real-run-aws-retail.json"), "utf8"));
    expect(duplicateNodeIconLabels(d.nodes)).toEqual(['warning duplicate-node-icon-label net-waf, sec-waf: same icon "aws.waf" and label "AWS WAF"']);
  });

  it("flags same icon and same label ignoring case and spacing", () => {
    expect(duplicateNodeIconLabels([n("a", "AWS  WAF"), n("b", "aws waf")])).toHaveLength(1);
  });

  it("does not flag copies whose labels differ, including a trailing parenthetical", () => {
    expect(duplicateNodeIconLabels([n("a", "Database"), n("b", "Database (DR)")])).toEqual([]);
    expect(duplicateNodeIconLabels([n("a", "Load balancer (Frankfurt)"), n("b", "Load balancer (Ireland)")])).toEqual([]);
    expect(duplicateNodeIconLabels([n("a", "Subnet 1"), n("b", "Subnet 2")])).toEqual([]);
    expect(duplicateNodeIconLabels([n("a", "Primary WAF"), n("b", "DR WAF")])).toEqual([]);
  });

  it("does not flag the same label on different icons", () => {
    expect(duplicateNodeIconLabels([n("a", "Gateway", "aws.waf"), n("b", "Gateway", "aws.cloudfront")])).toEqual([]);
  });

  it("flags a label that only gains a trailing 2, 'second' or 'another', or a leading one", () => {
    for (const other of ["AWS WAF 2", "AWS WAF (second)", "AWS WAF another", "Second AWS WAF", "Another AWS WAF"]) {
      expect(duplicateNodeIconLabels([n("a", "AWS WAF"), n("b", other)]), other).toHaveLength(1);
    }
  });
});

describe("merge duplicate-node-icon-label warning", () => {
  let dir: string;
  let cache: string;
  let k = 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "ca dupnode "));
    cache = join(dir, "cache");
    writeStubIconCache(cache, ["aws.waf"]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => vi.restoreAllMocks());

  const frag = (nodes: unknown[]) => ({ nodes, groups: [], edges: [], assumptions: [], risks: [], openQuestions: [], securityNotes: [], costNotes: [] });
  const w = (name: string, v: unknown) => {
    const p = join(dir, `${k++}-${name}`);
    writeFileSync(p, JSON.stringify(v));
    return p;
  };
  async function merge(...frags: unknown[]) {
    let err = "";
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (err += a.join(" ") + "\n"));
    vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void (err += a.join(" ") + "\n"));
    const target = join(dir, `${k++}-diagram.json`);
    const meta = w("meta.json", { title: "T", summary: "S", requirements: [], useCases: [] });
    const code = await main(["merge", "--out", target, "--meta", meta, ...frags.map((f) => w("f.json", f)), "--cache-dir", cache]);
    return { code, err, target };
  }

  it("warns, exits 0 and still writes the file when two fragments draw the same service", async () => {
    const r = await merge(frag([n("net-waf", "AWS WAF")]), frag([n("sec-waf", "AWS WAF")]));
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain('warning duplicate-node-icon-label net-waf, sec-waf: same icon "aws.waf" and label "AWS WAF"');
    expect(existsSync(r.target)).toBe(true);
  });

  it("stays quiet for disaster-recovery copies with different labels", async () => {
    const r = await merge(frag([n("net-waf", "AWS WAF")]), frag([n("net-waf-dr", "AWS WAF (DR)")]));
    expect(r.code, r.err).toBe(0);
    expect(r.err).not.toContain("duplicate-node-icon-label");
  });
});
