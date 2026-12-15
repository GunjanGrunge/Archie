import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, "..");
const pluginRoot = resolve(rendererRoot, "..");
const repoRoot = resolve(pluginRoot, "..", "..");

// The old working name is built from pieces so that this file does not match itself.
const OLD = ["cloud" + "-architect", "cloud" + "_architect", "CLOUD" + "_ARCHITECT"];

const TEXT = /\.(md|json|ts|mjs|js|yml|yaml|txt)$|^(LICENSE|NOTICE|\.gitignore|\.gitattributes)$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "dist" || e === ".git") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (TEXT.test(e)) out.push(p);
  }
  return out;
}

const read = (p: string) => readFileSync(p, "utf8");
const json = (p: string) => JSON.parse(read(p));

describe("naming and repository metadata", () => {
  it("no tracked plugin or root file still uses the old working name", () => {
    const files = [
      ...walk(pluginRoot),
      ...["README.md", "LICENSE", "NOTICE", "CONTRIBUTING.md", "SECURITY.md", ".gitignore", ".gitattributes"]
        .map((f) => join(repoRoot, f))
        .filter(existsSync),
      join(repoRoot, "assets", "README.md"),
      join(repoRoot, ".claude-plugin", "marketplace.json"),
      ...(existsSync(join(repoRoot, ".github")) ? walk(join(repoRoot, ".github")) : []),
    ];
    expect(files.length).toBeGreaterThan(30);
    const hits: string[] = [];
    for (const f of files) {
      const text = read(f);
      for (const old of OLD) if (text.includes(old)) hits.push(`${f}: ${old}`);
    }
    expect(hits).toEqual([]);
    expect(existsSync(join(rendererRoot, "bin", "archie.mjs"))).toBe(true);
  });

  it("plugin.json names the plugin archie under Apache-2.0", () => {
    const p = json(join(pluginRoot, ".claude-plugin", "plugin.json"));
    expect(p.name).toBe("archie");
    expect(p.license).toBe("Apache-2.0");
    expect(p.repository).toBe("https://github.com/GunjanGrunge/Archie");
  });

  it("marketplace.json points at a folder that holds the plugin manifest", () => {
    const m = json(join(repoRoot, ".claude-plugin", "marketplace.json"));
    expect(m.name).toBe("archie");
    expect(m.owner.name).toBe("Gunjan");
    const entry = m.plugins.find((x: { name: string }) => x.name === "archie");
    expect(entry).toBeDefined();
    expect(entry.source).toBe("./plugins/archie");
    expect(existsSync(join(repoRoot, entry.source, ".claude-plugin", "plugin.json"))).toBe(true);
  });

  it("versions agree across plugin.json, marketplace.json and the renderer package", () => {
    const plugin = json(join(pluginRoot, ".claude-plugin", "plugin.json")).version;
    const market = json(join(repoRoot, ".claude-plugin", "marketplace.json")).plugins[0].version;
    const pkg = json(join(rendererRoot, "package.json"));
    const lock = json(join(rendererRoot, "package-lock.json"));
    expect(market).toBe(plugin);
    expect(pkg.version).toBe(plugin);
    expect(lock.version).toBe(plugin);
    expect(pkg.name).toBe("archie-renderer");
    expect(lock.name).toBe("archie-renderer");
    expect(pkg.license).toBe("Apache-2.0");
    expect(Object.keys(pkg.bin)).toEqual(["archie"]);
  });

  it("LICENSE is the Apache License 2.0 and NOTICE names the author", () => {
    const lic = read(join(repoRoot, "LICENSE"));
    expect(lic).toContain("Apache License");
    expect(lic).toContain("Version 2.0, January 2004");
    expect(lic).toContain("APPENDIX: How to apply the Apache License to your work.");
    expect(read(join(repoRoot, "NOTICE"))).toContain("Gunjan");
  });

  it("the assets README exists and every asset the repository README references exists", () => {
    expect(existsSync(join(repoRoot, "assets", "README.md"))).toBe(true);
    const readme = read(join(repoRoot, "README.md"));
    const refs = [...readme.matchAll(/assets\/[A-Za-z0-9._-]+\.(?:png|svg|ico)/g)].map((m) => m[0]);
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(existsSync(join(repoRoot, r)), r).toBe(true);
  });
});
