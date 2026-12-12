import { describe, it, expect, vi, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { buildCatalog, defaultAliasesPath } from "../src/icons/catalog.js";
import {
  ensureIconPacks,
  fetchTimeoutMs,
  IconSetupError,
  installedProviders,
  loadSources,
  OVERRIDE_FILE,
  type IconSource,
} from "../src/icons/fetch.js";
import { main } from "../src/cli.js";

const here = dirname(fileURLToPath(import.meta.url));
const PACKS = join(here, "fixtures", "packs");

const tempDirs: string[] = [];
function temp(name = "cache dir"): string {
  const base = mkdtempSync(join(tmpdir(), "ca res "));
  tempDirs.push(base);
  return join(base, name);
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function zipFixturePack(provider: string, pack: string, extra: Record<string, string> = {}): Uint8Array {
  const root = join(PACKS, provider, pack);
  const entries: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else entries[relative(root, p).split("\\").join("/")] = readFileSync(p);
    }
  };
  walk(root);
  for (const [k, v] of Object.entries(extra)) entries[k] = new TextEncoder().encode(v);
  return zipSync(entries);
}

const SRC = (provider: IconSource["provider"], name: string): IconSource => ({
  provider,
  url: `https://example.test/${name}.zip`,
  format: "zip",
  licenceUrl: "https://example.test/terms",
});
const zipResponse = (bytes: Uint8Array) => new Response(bytes, { status: 200 });

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const warn: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(a.join(" ")));
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void warn.push(a.join(" ")));
  return { out, err, warn };
}

describe("per-provider failures are not fatal", () => {
  it("keeps the providers that downloaded, warns once for the failed source and does not throw", async () => {
    const cacheDir = temp();
    const warnings: string[] = [];
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith("az.zip") ? zipResponse(zipFixturePack("azure", "Azure_Public_Service_Icons_V25")) : Promise.reject(new TypeError("fetch failed")),
    );
    await ensureIconPacks({
      cacheDir,
      sources: [SRC("azure", "az"), SRC("aws", "aws")],
      fetchFn: fetchFn as unknown as typeof fetch,
      onWarning: (m) => warnings.push(m),
    });
    expect(installedProviders(cacheDir)).toEqual(["azure"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("aws");
    expect(warnings[0]).toContain("https://example.test/aws.zip");
    expect(warnings[0]).toContain("--from-zip");
    expect(buildCatalog(cacheDir, defaultAliasesPath()).list("azure")).toHaveLength(3);
  });

  it("throws IconSetupError only when no pack at all is available, and the text names the proxy and the manual route", async () => {
    const cacheDir = temp();
    const fetchFn = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const warnings: string[] = [];
    const err = await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az"), SRC("aws", "aws")], fetchFn, onWarning: (m) => warnings.push(m) }).catch((e) => e);
    expect(err).toBeInstanceOf(IconSetupError);
    expect(err.message).toMatch(/connect to the internet/i);
    expect(err.message).toContain("HTTPS_PROXY");
    expect(err.message).toContain("--from-zip");
    expect(err.message).toContain("setup-icons");
    expect(warnings).toHaveLength(2);
  });

  it("does not retry a source whose download failed minutes ago when asked to skip recent failures", async () => {
    const cacheDir = temp();
    const first = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az"), SRC("aws", "aws")], fetchFn: first, onWarning: () => {} }).catch(() => {});
    expect(first).toHaveBeenCalledTimes(2);
    const second = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const warnings: string[] = [];
    await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn: second, skipRecentFailures: true, onWarning: (m) => warnings.push(m) }).catch(() => {});
    expect(second).not.toHaveBeenCalled();
    expect(warnings[0]).toContain("setup-icons");
  });
});

describe("download timeout", () => {
  it("gives up on a fetch that never resolves and says so, without hanging", async () => {
    const cacheDir = temp();
    const fetchFn = vi.fn(() => new Promise<Response>(() => {})); // ignores the abort signal on purpose
    const t0 = Date.now();
    const err = await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn: fetchFn as unknown as typeof fetch, timeoutMs: 80 }).catch((e) => e);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(err).toBeInstanceOf(IconSetupError);
    expect(err.message).toMatch(/timed out after/);
    expect(err.message).toContain("CLOUD_ARCHITECT_FETCH_TIMEOUT_MS");
  });

  it("passes an abort signal to fetch and aborts it on timeout", async () => {
    const cacheDir = temp();
    let signal: AbortSignal | undefined;
    const fetchFn = vi.fn((_url: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn: fetchFn as unknown as typeof fetch, timeoutMs: 50 }).catch(() => {});
    expect(signal?.aborted).toBe(true);
  });

  it("reads the timeout from CLOUD_ARCHITECT_FETCH_TIMEOUT_MS, defaulting to 120 s", () => {
    expect(fetchTimeoutMs({})).toBe(120_000);
    expect(fetchTimeoutMs({ CLOUD_ARCHITECT_FETCH_TIMEOUT_MS: "1500" })).toBe(1500);
    expect(fetchTimeoutMs({ CLOUD_ARCHITECT_FETCH_TIMEOUT_MS: "soon" })).toBe(120_000);
    expect(fetchTimeoutMs({ CLOUD_ARCHITECT_FETCH_TIMEOUT_MS: "-5" })).toBe(120_000);
  });
});

describe("setup-icons --from-zip", () => {
  it("installs a downloaded zip through the safe unpack path and then prefers it over downloads", async () => {
    const cacheDir = temp();
    const base = temp("zips");
    mkdirSync(base, { recursive: true });
    const zipPath = join(base, "Icon-package_manual.zip");
    writeFileSync(
      zipPath,
      zipFixturePack("aws", "Icon-package_07312026", {
        "__MACOSX/x/._junk.svg": "junk",
        "../escape.svg": "<svg/>",
        "a/../../escape2.svg": "<svg/>",
        "readme.txt": "text",
      }),
    );
    const io = capture();
    expect(await main(["setup-icons", "--from-zip", "aws", zipPath, "--cache-dir", cacheDir])).toBe(0);
    expect(io.out.join("\n")).toMatch(/aws: \d+ icons/);

    const pack = join(cacheDir, "aws", "Icon-package_manual");
    const marker = JSON.parse(readFileSync(join(pack, ".pack.json"), "utf8"));
    expect(marker.file).toBe("Icon-package_manual.zip");
    expect(marker.url).toBeUndefined();
    expect(marker.manual).toBe(true);
    expect(existsSync(join(cacheDir, "escape.svg"))).toBe(false);
    expect(existsSync(join(cacheDir, "aws", "escape.svg"))).toBe(false);
    expect(existsSync(join(cacheDir, "escape2.svg"))).toBe(false);
    expect(readdirSync(pack).some((f) => f.endsWith(".txt"))).toBe(false);
    expect(buildCatalog(cacheDir, defaultAliasesPath()).list("aws").length).toBeGreaterThan(0);

    // later runs neither download nor warn for aws
    const fetchFn = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const warnings: string[] = [];
    await ensureIconPacks({ cacheDir, sources: [SRC("aws", "aws")], fetchFn, onWarning: (m) => warnings.push(m) });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(warnings).toEqual([]);
  });

  it("replaces an older official aws pack with the manual one", async () => {
    const cacheDir = temp();
    await ensureIconPacks({
      cacheDir,
      sources: [SRC("aws", "aws-q2")],
      fetchFn: (async () => zipResponse(zipFixturePack("aws", "Icon-package_07312026"))) as unknown as typeof fetch,
    });
    const base = temp("zips");
    mkdirSync(base, { recursive: true });
    const zipPath = join(base, "aws-new.zip");
    writeFileSync(zipPath, zipFixturePack("aws", "Icon-package_07312026"));
    capture();
    expect(await main(["setup-icons", "--from-zip", "aws", zipPath, "--cache-dir", cacheDir])).toBe(0);
    expect(readdirSync(join(cacheDir, "aws")).filter((n) => !n.startsWith("."))).toEqual(["aws-new"]);
  });

  it.each([
    [["setup-icons", "--from-zip", "digitalocean", "x.zip"], "provider"],
    [["setup-icons", "--from-zip", "aws"], "zip"],
  ])("exits 2 for bad usage %j", async (args) => {
    const io = capture();
    expect(await main([...args, "--cache-dir", temp()])).toBe(2);
    expect(io.err.join("\n")).toContain("--from-zip");
  });

  it("exits 2 for a missing file and for something that is not a zip, leaving no pack behind", async () => {
    const cacheDir = temp();
    const base = temp("zips");
    mkdirSync(base, { recursive: true });
    const bad = join(base, "bad.zip");
    writeFileSync(bad, "not a zip at all");
    const io = capture();
    expect(await main(["setup-icons", "--from-zip", "azure", join(base, "nope.zip"), "--cache-dir", cacheDir])).toBe(2);
    expect(io.err.join("\n")).toMatch(/file not found/);
    expect(await main(["setup-icons", "--from-zip", "azure", bad, "--cache-dir", cacheDir])).toBe(2);
    expect(installedProviders(cacheDir)).toEqual([]);
  });
});

describe("icon source overrides", () => {
  const writeJson = (path: string, v: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(v));
  };

  it("replaces a shipped entry by provider and name, and adds new ones", () => {
    const cacheDir = temp();
    const file = join(temp("o"), "sources.json");
    writeJson(file, [
      { provider: "aws", url: "https://example.test/new-aws.zip" },
      { provider: "gcp", name: "gcp-extra", url: "https://example.test/gcp-extra.zip", licenceUrl: "https://example.test/l" },
    ]);
    const sources = loadSources(cacheDir, { CLOUD_ARCHITECT_ICON_SOURCES: file });
    const aws = sources.filter((s) => s.provider === "aws");
    expect(aws).toHaveLength(1);
    expect(aws[0].url).toBe("https://example.test/new-aws.zip");
    expect(aws[0].licenceUrl).toMatch(/aws\.amazon\.com/); // inherited
    expect(sources.filter((s) => s.provider === "gcp").map((s) => s.name)).toEqual(["gcp-core", "gcp-legacy", "gcp-extra"]);
    expect(sources.find((s) => s.provider === "azure")?.url).toMatch(/Azure_Public/);
  });

  it("the environment file wins over <cacheDir>/icon-sources.json", () => {
    const cacheDir = temp();
    writeJson(join(cacheDir, OVERRIDE_FILE), [{ provider: "aws", url: "https://example.test/from-cache-dir.zip" }]);
    expect(loadSources(cacheDir, {}).find((s) => s.provider === "aws")?.url).toBe("https://example.test/from-cache-dir.zip");
    const env = join(temp("o"), "s.json");
    writeJson(env, [{ provider: "aws", url: "https://example.test/from-env.zip" }]);
    expect(loadSources(cacheDir, { CLOUD_ARCHITECT_ICON_SOURCES: env }).find((s) => s.provider === "aws")?.url).toBe("https://example.test/from-env.zip");
  });

  it("rejects non-https URLs, bad providers and unreadable files, and the CLI exits 2", async () => {
    const cacheDir = temp();
    const file = join(temp("o"), "s.json");
    writeJson(file, [{ provider: "aws", url: "http://example.test/aws.zip" }]);
    expect(() => loadSources(cacheDir, { CLOUD_ARCHITECT_ICON_SOURCES: file })).toThrow(/only https/);
    writeJson(file, [{ provider: "oracle", url: "https://example.test/a.zip" }]);
    expect(() => loadSources(cacheDir, { CLOUD_ARCHITECT_ICON_SOURCES: file })).toThrow(/provider/);
    expect(() => loadSources(cacheDir, { CLOUD_ARCHITECT_ICON_SOURCES: join(cacheDir, "missing.json") })).toThrow(/file not found/);
    writeJson(file, [{ provider: "aws", url: "file:///etc/passwd" }]);
    vi.stubEnv("CLOUD_ARCHITECT_ICON_SOURCES", file);
    const io = capture();
    expect(await main(["setup-icons", "--cache-dir", cacheDir])).toBe(2);
    expect(io.err.join("\n")).toMatch(/only https/);
  });

  it("downloads from the overridden URL", async () => {
    const cacheDir = temp();
    const file = join(temp("o"), "s.json");
    writeJson(file, [{ provider: "azure", url: "https://example.test/override-azure.zip" }]);
    vi.stubEnv("CLOUD_ARCHITECT_ICON_SOURCES", file);
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(String(url));
        const provider = String(url).includes("azure") ? "azure" : String(url).includes("awsstatic") ? "aws" : "gcp";
        return zipResponse(zipFixturePack(provider, provider === "azure" ? "Azure_Public_Service_Icons_V25" : provider === "aws" ? "Icon-package_07312026" : "google-cloud-legacy-icons"));
      }),
    );
    capture();
    expect(await main(["setup-icons", "--cache-dir", cacheDir])).toBe(0);
    expect(urls).toContain("https://example.test/override-azure.zip");
    expect(urls.some((u) => u.includes("Azure_Public_Service_Icons_V25"))).toBe(false);
  });
});

describe("commands with a missing provider pack", () => {
  /** A cache with only the azure fixture pack. */
  async function azureOnly(): Promise<string> {
    const cacheDir = temp();
    await ensureIconPacks({
      cacheDir,
      sources: loadSources().filter((s) => s.provider === "azure"),
      fetchFn: (async () => zipResponse(zipFixturePack("azure", "Azure_Public_Service_Icons_V25"))) as unknown as typeof fetch,
    });
    return cacheDir;
  }

  const diagram = {
    schemaVersion: 1,
    title: "Mixed",
    summary: "s",
    requirements: [],
    useCases: [],
    nodes: [
      { id: "a", label: "Web", icon: "aws.ec2" },
      { id: "b", label: "Box", icon: "generic.server" },
    ],
    groups: [],
    edges: [],
    assumptions: [],
    risks: [],
    openQuestions: [],
    securityNotes: [],
    costNotes: [],
  };

  it("validate reports the icons of the missing provider as unknown, with the pack-not-installed hint", async () => {
    const cacheDir = await azureOnly();
    const file = join(temp("d"), "diagram.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(diagram));
    const io = capture();
    expect(await main(["validate", file, "--cache-dir", cacheDir])).toBe(0);
    const text = io.out.join("\n");
    expect(text).toMatch(/warning unknown-icon a .*aws icon pack is not installed: run setup-icons or see README \(Icon packs\)/);
    expect(text).not.toMatch(/generic\.server/);
  });

  it("list-icons for the missing provider exits 3 with the manual route, other providers still work", async () => {
    const cacheDir = await azureOnly();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    const io = capture();
    expect(await main(["list-icons", "--provider", "aws", "--cache-dir", cacheDir])).toBe(3);
    expect(io.err.join("\n")).toContain("--from-zip aws");
    const io2 = capture();
    expect(await main(["list-icons", "--provider", "azure", "--cache-dir", cacheDir])).toBe(0);
    expect(io2.out.length).toBeGreaterThan(0);
    expect(io2.warn.join("\n")).toContain("aws icon pack");
  });

  it("render still works and draws the unknown icon as a generic shape", async () => {
    const cacheDir = await azureOnly();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    const file = join(temp("d"), "diagram.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(diagram));
    const io = capture();
    expect(await main(["render", file, "--formats", "html", "--out", join(dirname(file), "out"), "--cache-dir", cacheDir])).toBe(0);
    expect(io.out.join("\n")).toMatch(/Missing icons .*aws\.ec2/);
  });
});

describe("help", () => {
  it("separates every command name from its summary by at least two spaces", async () => {
    const io = capture();
    expect(await main(["--help"])).toBe(0);
    const text = io.out.join("\n");
    expect(text).not.toMatch(/check-fragment[A-Z]/);
    expect(text).toMatch(/check-fragment {2,}Check one specialist/);
    expect(text).toContain("--from-zip");
  });
});
