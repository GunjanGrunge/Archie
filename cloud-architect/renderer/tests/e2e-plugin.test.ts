import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import { XMLValidator } from "fast-xml-parser";
import { writeStubIconCache } from "./helpers/stub-icons.js";

/**
 * Offline end-to-end smoke test: the pipeline the architect skill prescribes, driven through the real
 * launcher (`node bin/cloud-architect.mjs ...`) with a stub icon cache, in a folder whose path contains a
 * space and a non-ASCII character. The fragments are the worked examples from the agent files.
 */
const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = join(here, "..");
const pluginRoot = join(rendererRoot, "..");
const LAUNCHER = join(rendererRoot, "bin", "cloud-architect.mjs");
const ready = () => existsSync(join(rendererRoot, "dist", "cli.js")) && existsSync(join(rendererRoot, "node_modules", ".install-ok"));
// A development checkout (full `npm ci`, built) has no launcher marker. The launcher's first-run install omits
// dev dependencies, so it must not run over such a checkout and strip vitest: mark the dev install as complete.
if (!ready() && existsSync(join(rendererRoot, "dist", "cli.js")) && existsSync(join(rendererRoot, "node_modules", "vitest"))) {
  writeFileSync(join(rendererRoot, "node_modules", ".install-ok"), "marked by tests/e2e-plugin.test.ts: development install\n");
}
// When the renderer is not installed or built, let the launcher try its first-run setup once (npm ci --omit=dev + build).
// That is the one place where the test suite may touch the network (the npm registry); without network it fails,
// and the test is skipped with a message instead of failing.
if (!ready()) {
  spawnSync(process.execPath, [LAUNCHER, "--help"], { cwd: rendererRoot, encoding: "utf8", timeout: 50_000 });
}
const haveDist = ready();
if (!haveDist) console.warn("e2e-plugin: renderer is not installed or built and the first-run setup failed (offline?); test skipped");

const read = (p: string) => readFileSync(p, "utf8");
const jsonBlocks = (agent: string): string[] =>
  [...read(join(pluginRoot, "agents", `${agent}.md`)).matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
const AGENTS = ["network-topology", "identity-security", "compute-data", "ops-cost-review"];
const PREFIX: Record<string, string> = { "network-topology": "net-", "identity-security": "sec-", "compute-data": "app-" };

let base: string;
let cache: string;
let workDir: string;

function cli(args: string[], withCache = true) {
  const r = spawnSync(process.execPath, [LAUNCHER, ...args, ...(withCache ? ["--cache-dir", cache] : [])], {
    cwd: workDir,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "", text: (r.stdout ?? "") + (r.stderr ?? "") };
}

describe.runIf(haveDist)("plugin pipeline through the real launcher (offline)", () => {
  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "ca plugin Größe "));
    cache = join(base, "icon cache");
    workDir = join(base, "project dir");
    mkdirSync(workDir, { recursive: true });
    const icons = AGENTS.flatMap((a) => jsonBlocks(a).flatMap((b) => (JSON.parse(b).nodes as { icon: string }[]).map((n) => n.icon)));
    writeStubIconCache(cache, icons);
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it("warm-up, slug, skeleton, fragments, merge, validate, render all formats, diff", () => {
    // warm-up
    const help = cli(["--help"], false);
    expect(help.code, help.text).toBe(0);
    expect(help.out).toContain("check-fragment");
    const list = cli(["list-icons", "--provider", "azure", "--limit", "3"]);
    expect(list.code, list.text).toBe(0);
    expect(list.out.trim().split("\n").length).toBeGreaterThan(0);

    // slug
    const slug = cli(["slug", "Contoso Landing Zone"], false);
    expect(slug.code, slug.text).toBe(0);
    expect(slug.out.trim()).toBe("contoso-landing-zone");

    // folder and skeleton (the example in the skill's reference)
    const folder = join(workDir, "diagrams", slug.out.trim());
    const frags = join(folder, "fragments");
    mkdirSync(frags, { recursive: true });
    const skill = read(join(pluginRoot, "skills", "architect", "SKILL.md")) + read(join(pluginRoot, "skills", "architect", "reference.md"));
    const skeleton = join(frags, "skeleton.json");
    writeFileSync(skeleton, skill.match(/```json skeleton\r?\n([\s\S]*?)```/)![1]);

    // the worked-example fragments, copied into fragments/
    const paths: string[] = [];
    for (const a of AGENTS) {
      jsonBlocks(a).forEach((b, i) => {
        const p = join(frags, `${a}${i ? `-${i}` : ""}.json`);
        writeFileSync(p, b);
        paths.push(p);
      });
    }
    const wiring = join(frags, "wiring.json");
    writeFileSync(wiring, jsonBlocks("composer")[0]);
    const meta = join(frags, "meta.json");
    writeFileSync(meta, JSON.stringify({ title: "Contoso landing zone", summary: "A small hub and spoke.", requirements: ["R1"], useCases: ["U1"] }));

    for (const a of AGENTS) {
      const args = ["check-fragment", join(frags, `${a}.json`), "--skeleton", skeleton];
      if (PREFIX[a]) args.push("--prefix", PREFIX[a]);
      const c = cli(args);
      expect(c.code, `${a}: ${c.text}`).toBe(0);
    }

    // merge, validate
    const diagram = join(folder, "diagram.json");
    const merged = cli(["merge", "--out", diagram, "--meta", meta, "--skeleton", skeleton, ...paths, wiring]);
    expect(merged.code, merged.text).toBe(0);
    expect(statSync(diagram).size).toBeGreaterThan(0);
    const valid = cli(["validate", diagram]);
    expect(valid.code, valid.text).toBe(0);

    // render all four formats
    const rendered = cli(["render", diagram, "--formats", "png,jpeg,html,pptx", "--out", folder]);
    expect(rendered.code, rendered.text).toBe(0);
    const files = readdirSync(folder);
    const pick = (ext: string) => files.find((f) => f.endsWith(`.${ext}`));
    for (const ext of ["png", "jpeg", "html", "pptx"]) {
      const f = pick(ext);
      expect(f, `${ext} written`).toBeDefined();
      expect(statSync(join(folder, f!)).size, ext).toBeGreaterThan(0);
      expect(rendered.out, ext).toContain(f!);
    }
    expect([...readFileSync(join(folder, pick("png")!)).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect([...readFileSync(join(folder, pick("jpeg")!)).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);

    // the PPTX unzips and its slide XML is well-formed
    const zip = unzipSync(new Uint8Array(readFileSync(join(folder, pick("pptx")!))));
    const slides = Object.keys(zip).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    expect(slides.length).toBeGreaterThan(0);
    for (const s of slides) expect(XMLValidator.validate(strFromU8(zip[s])), s).toBe(true);

    // the HTML page has no external resource references
    const html = read(join(folder, pick("html")!));
    expect(html).toContain("<svg");
    expect(html).not.toMatch(/(?:src|href|action|poster|data)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/url\(\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/@import|<link\b|<iframe|<img\b/i);

    // diff between two merges: without the wiring pass the wiring edges disappear
    const next = join(folder, "diagram.next.json");
    const again = cli(["merge", "--out", next, "--meta", meta, ...paths]);
    expect(again.code, again.text).toBe(0);
    const d = cli(["diff", diagram, next], false);
    expect(d.code, d.text).toBe(0);
    expect(d.out).toMatch(/^- edge /m);
  }, 60_000);
});
