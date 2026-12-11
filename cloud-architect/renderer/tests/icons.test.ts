import { describe, it, expect, vi, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { assignIconIds, buildCatalog, defaultAliasesPath } from "../src/icons/catalog.js";
import {
  defaultCacheDir,
  ensureIconPacks,
  IconSetupError,
  loadSources,
  type IconSource,
} from "../src/icons/fetch.js";
import { main } from "../src/cli.js";

const here = dirname(fileURLToPath(import.meta.url));
const PACKS = join(here, "fixtures", "packs");
const ALIASES = defaultAliasesPath();

const tempDirs: string[] = [];
function tempCache(name = "cache dir with spaces"): string {
  const base = mkdtempSync(join(tmpdir(), "ca icons "));
  tempDirs.push(base);
  return join(base, name);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Zip every file under tests/fixtures/packs/<provider>/<pack>/ (paths relative to the pack). */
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

describe("buildCatalog (fixture packs)", () => {
  const catalog = buildCatalog(PACKS, ALIASES);

  it("resolves azure.firewall and the alias 'Azure Firewall' to the same entry", () => {
    const byId = catalog.resolve("azure.firewall");
    expect(byId).toBeDefined();
    expect(byId?.provider).toBe("azure");
    expect(catalog.resolve("Azure Firewall")).toBe(byId);
    expect(catalog.resolve("  azure   firewall ")).toBe(byId);
    expect(catalog.svg("azure.firewall")).toContain("10084-icon-service-Firewalls.svg");
  });

  it("reports unknown ids as absent", () => {
    expect(catalog.has("azure.nope")).toBe(false);
    expect(catalog.resolve("azure.nope")).toBeUndefined();
    expect(catalog.has("azure.firewall")).toBe(true);
    expect(() => catalog.svg("azure.nope")).toThrow(/azure\.nope/);
  });

  it("has the built-in neutral shapes", () => {
    const ids = [
      "generic.user", "generic.internet", "onprem.datacenter", "generic.service", "generic.database", "generic.server",
      "generic.storage", "generic.network", "generic.security", "generic.queue", "generic.monitor", "generic.api",
      "generic.container", "generic.function", "onprem.server", "onprem.firewall",
    ];
    for (const id of ids) {
      expect(catalog.has(id), id).toBe(true);
      expect(catalog.svg(id)).toMatch(/^<svg[\s\S]*<\/svg>$/);
      expect(catalog.svg(id)).not.toMatch(/<(script|image|text|foreignObject)/);
      expect(catalog.resolve(id)?.label.length).toBeGreaterThan(2);
    }
    expect(catalog.resolve("message queue")?.id).toBe("generic.queue");
    expect(catalog.resolve("Kafka")?.id).toBe("generic.queue");
    expect(catalog.resolve("SIEM")?.id).toBe("generic.security");
    expect(catalog.resolve("Perimeter firewall")?.id).toBe("onprem.firewall");
    expect(catalog.resolve("generic.user")?.provider).toBe("generic");
    expect(catalog.resolve("onprem.datacenter")?.provider).toBe("onprem");
  });

  it("derives ids for every cloud and keeps one entry per id", () => {
    expect(catalog.list("azure").map((e) => e.id)).toEqual([
      "azure.app-service",
      "azure.firewall",
      "azure.virtual-network",
    ]);
    expect(catalog.list("aws").map((e) => e.id)).toEqual([
      "aws.lambda",
      "aws.virtual-private-cloud",
      "aws.vpc-nat-gateway",
    ]);
    expect(catalog.list("gcp").map((e) => e.id)).toEqual(["gcp.bigquery", "gcp.cloud-run", "gcp.cloud-sql"]);
    const all = catalog.list().map((e) => e.id);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain("generic.internet");
  });

  it("prefers the largest SVG when a name appears in several sizes or packs", () => {
    expect(catalog.resolve("aws.virtual-private-cloud")?.file).toMatch(/_64\.svg$/);
    expect(catalog.resolve("gcp.cloud-run")?.file).toMatch(/CloudRun-512-color-rgb\.svg$/);
    expect(catalog.svg("gcp.cloud-run")).toContain("CloudRun-512-color-rgb.svg");
  });

  it("resolves seeded aliases for each cloud", () => {
    expect(catalog.resolve("Amazon VPC")?.id).toBe("aws.virtual-private-cloud");
    expect(catalog.resolve("AWS Lambda")?.id).toBe("aws.lambda");
    expect(catalog.resolve("Cloud Run")?.id).toBe("gcp.cloud-run");
    expect(catalog.resolve("AzFW")?.id).toBe("azure.firewall");
  });
});

describe("aliases.json", () => {
  const raw = JSON.parse(readFileSync(ALIASES, "utf8")) as Record<string, Record<string, string>>;

  it("maps names to well-formed ids of the section's provider", () => {
    for (const [provider, map] of Object.entries(raw)) {
      for (const id of Object.values(map)) expect(id).toMatch(new RegExp(`^${provider}\\.[a-z0-9]+(-[a-z0-9]+)*$`));
    }
  });

  it("never uses the same name for two clouds", () => {
    const names = Object.values(raw).flatMap((m) => Object.keys(m).map((k) => k.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim()));
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });
});

describe("assignIconIds (file name -> id rules)", () => {
  const ids = (provider: "azure" | "aws" | "gcp", paths: string[]) =>
    Object.fromEntries(assignIconIds(provider, paths).map((e) => [e.id, e.file]));

  it("strips Azure numeric prefixes and the Azure/Microsoft brand prefix, singularises the last word", () => {
    const r = ids("azure", [
      "p/Icons/networking/10084-icon-service-Firewalls.svg",
      "p/Icons/databases/10121-icon-service-Azure-Cosmos-DB.svg",
      "p/Icons/containers/10023-icon-service-Kubernetes-Services.svg",
      "p/Icons/monitor/00012-icon-service-Application-Insights.svg",
      "p/Icons/analytics/033805167-icon-service-Azure-Databricks.svg",
      "p/Icons/other/00024-icon-service-Operation-Log-(Classic).svg",
      "p/Icons/security/10245-icon-service-Microsoft-Defender-for-Cloud.svg",
      "p/Icons/databases/02827-icon-service-Data-Factories.svg",
    ]);
    expect(Object.keys(r).sort()).toEqual([
      "azure.application-insights",
      "azure.cosmos-db",
      "azure.data-factory",
      "azure.databricks",
      "azure.defender-for-cloud",
      "azure.firewall",
      "azure.kubernetes-service",
      "azure.operation-log-classic",
    ]);
  });

  it("handles irregular names found in the real Azure pack", () => {
    const r = assignIconIds("azure", [
      "p/Icons/new icons/030777508 -icon-service-Service-Group-Relationships.svg",
      "p/Icons/management + governance/030777508-icon-service-Service-Group-Relationships.svg",
      "p/Icons/other/10778-icon-service-RTOS.svg",
      "p/Icons/integration/10206-icon-service-Event-Grid-Topics.svg",
      "p/Icons/ai + machine learning/00794-icon-service-Face-APIs.svg",
    ]);
    expect(r.map((e) => e.id)).toEqual([
      "azure.event-grid-topic",
      "azure.face-api",
      "azure.rtos",
      "azure.service-group-relationship",
    ]);
  });

  it("keeps the full name when shortening would make two different icons collide", () => {
    const r = ids("azure", [
      "p/Icons/networking/01105-icon-service-Private-Link-Service.svg",
      "p/Icons/networking/02209-icon-service-Private-Link-Services.svg",
      "p/Icons/databases/02390-icon-service-Azure-SQL.svg",
      "p/Icons/databases/99999-icon-service-SQL.svg",
    ]);
    expect(Object.keys(r).sort()).toEqual([
      "azure.azure-sql",
      "azure.private-link-service",
      "azure.private-link-services",
      "azure.sql",
    ]);
    expect(r["azure.private-link-service"]).toMatch(/-Private-Link-Service\.svg$/);
  });

  it("dedupes the same Azure icon listed in several category folders", () => {
    const r = assignIconIds("azure", [
      "p/Icons/web/10035-icon-service-App-Services.svg",
      "p/Icons/compute/10035-icon-service-App-Services.svg",
    ]);
    expect(r.map((e) => e.id)).toEqual(["azure.app-service"]);
    expect(r[0].file).toBe("p/Icons/compute/10035-icon-service-App-Services.svg");
    expect(r[0].label).toBe("App Services");
  });

  it("strips AWS Arch_/Res_ prefixes, size and Light/Dark suffixes, and Amazon/AWS brand prefixes", () => {
    const r = ids("aws", [
      "p/Architecture-Service-Icons_07312026/Arch_Networking-Content-Delivery/32/Arch_Amazon-Virtual-Private-Cloud_32.svg",
      "p/Architecture-Service-Icons_07312026/Arch_Networking-Content-Delivery/64/Arch_Amazon-Virtual-Private-Cloud_64.svg",
      "p/Architecture-Service-Icons_07312026/Arch_General-Icons/64/Arch_AWS-Marketplace_Dark_64.svg",
      "p/Architecture-Service-Icons_07312026/Arch_General-Icons/64/Arch_AWS-Marketplace_Light_64.svg",
      "p/Resource-Icons_07312026/Res_Networking-Content-Delivery/Res_Amazon-VPC_NAT-Gateway_48.svg",
      "p/Resource-Icons_07312026/Res_General-Icons/Res_48_Light/Res_User_48_Light.svg",
      "p/Architecture-Group-Icons_07312026/Virtual-private-cloud-VPC_32.svg",
      "p/Architecture-Service-Icons_07312026/Arch_Compute/64/Arch_Amazon-EC2_64.svg",
      "p/Architecture-Service-Icons_07312026/Arch_Compute/64/Arch_Amazon-Elastic-Container-Services_64.svg",
      "p/Category-Icons_07312026/Arch-Category_32/Arch-Category_Analytics_32.svg",
      "__MACOSX/p/Architecture-Service-Icons_07312026/Arch_Compute/64/._Arch_AWS-Lambda_64.svg",
    ]);
    expect(Object.keys(r).sort()).toEqual([
      "aws.ec2",
      "aws.elastic-container-services",
      "aws.marketplace",
      "aws.user",
      "aws.virtual-private-cloud",
      "aws.virtual-private-cloud-vpc",
      "aws.vpc-nat-gateway",
    ]);
    expect(r["aws.virtual-private-cloud"]).toMatch(/_64\.svg$/);
    expect(r["aws.marketplace"]).toMatch(/_Light_64\.svg$/);
  });

  it("uses the product folder name for Google's 2025 SVG/ folders and prefers them over legacy icons", () => {
    const r = ids("gcp", [
      "core/Unique Icons/Cloud Run/SVG/CloudRun-512-color-rgb.svg",
      "core/Unique Icons/Compute Engine/SVG/ComputeEngine-512-color-rgb.svg",
      "legacy/cloud_run/cloud_run.svg",
      "legacy/text-to-speech/text-to-speech.svg",
      "legacy/identity-aware_proxy/identity-aware_proxy.svg",
    ]);
    expect(Object.keys(r).sort()).toEqual([
      "gcp.cloud-run",
      "gcp.compute-engine",
      "gcp.identity-aware-proxy",
      "gcp.text-to-speech",
    ]);
    expect(r["gcp.cloud-run"]).toMatch(/CloudRun-512/);
  });

  it("gives title-cased labels for lower-case legacy names", () => {
    const [e] = assignIconIds("gcp", ["legacy/cloud_run/cloud_run.svg"]);
    expect(e.label).toBe("Cloud Run");
  });
});

describe("defaultCacheDir", () => {
  it("uses LOCALAPPDATA on Windows (spaces kept)", () => {
    expect(defaultCacheDir("win32", { LOCALAPPDATA: "C:\\Users\\Jo Smith\\AppData\\Local" }, "C:\\Users\\Jo Smith")).toBe(
      "C:\\Users\\Jo Smith\\AppData\\Local\\cloud-architect\\icons",
    );
    expect(defaultCacheDir("win32", {}, "C:\\Users\\Jo Smith")).toBe(
      "C:\\Users\\Jo Smith\\AppData\\Local\\cloud-architect\\icons",
    );
  });

  it("uses ~/Library/Caches on macOS", () => {
    expect(defaultCacheDir("darwin", {}, "/Users/jo")).toBe("/Users/jo/Library/Caches/cloud-architect/icons");
  });

  it("uses XDG_CACHE_HOME or ~/.cache elsewhere", () => {
    expect(defaultCacheDir("linux", { XDG_CACHE_HOME: "/var/cache/jo" }, "/home/jo")).toBe(
      "/var/cache/jo/cloud-architect/icons",
    );
    expect(defaultCacheDir("linux", {}, "/home/jo")).toBe("/home/jo/.cache/cloud-architect/icons");
  });

  it("works with no arguments", () => {
    expect(defaultCacheDir()).toMatch(/cloud-architect[\\/]icons$/);
  });
});

describe("sources.json", () => {
  it("lists an https zip with a licence URL for azure, aws and gcp", () => {
    const sources = loadSources();
    for (const p of ["azure", "aws", "gcp"]) expect(sources.some((s) => s.provider === p)).toBe(true);
    for (const s of sources) {
      expect(s.format).toBe("zip");
      expect(s.url).toMatch(/^https:\/\/.+\.zip$/);
      expect(s.licenceUrl).toMatch(/^https:\/\//);
    }
  });
});

describe("ensureIconPacks", () => {
  it("throws IconSetupError mentioning setup-icons when the download fails and no cache exists", async () => {
    const cacheDir = tempCache();
    const fetchFn = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const err = await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn }).catch((e) => e);
    expect(err).toBeInstanceOf(IconSetupError);
    expect(err.message).toContain("setup-icons");
    expect(err.message).toMatch(/connect to the internet/i);
  });

  it("treats a non-OK HTTP response as a failed download", async () => {
    const cacheDir = tempCache();
    const fetchFn = vi.fn().mockResolvedValue(new Response("nope", { status: 404 }));
    await expect(ensureIconPacks({ cacheDir, sources: [SRC("aws", "aws")], fetchFn })).rejects.toBeInstanceOf(
      IconSetupError,
    );
  });

  it("downloads and unpacks into a cache path containing spaces, then reuses the cache without fetching", async () => {
    const cacheDir = tempCache();
    const zips: Record<string, Uint8Array> = {
      "https://example.test/az.zip": zipFixturePack("azure", "Azure_Public_Service_Icons_V25", {
        "__MACOSX/Icons/networking/._10084-icon-service-Firewalls.svg": "junk",
        "../escape.svg": "<svg/>",
        "Icons/readme.txt": "not an icon",
      }),
      "https://example.test/aws.zip": zipFixturePack("aws", "Icon-package_07312026"),
      "https://example.test/legacy.zip": zipFixturePack("gcp", "google-cloud-legacy-icons"),
    };
    const sources = [SRC("azure", "az"), SRC("aws", "aws"), SRC("gcp", "legacy")];
    const fetchFn = vi.fn(async (url: string | URL | Request) => zipResponse(zips[String(url)]));
    await ensureIconPacks({ cacheDir, sources, fetchFn: fetchFn as unknown as typeof fetch });
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(existsSync(join(dirname(cacheDir), "escape.svg"))).toBe(false);
    expect(existsSync(join(cacheDir, "escape.svg"))).toBe(false);

    const catalog = buildCatalog(cacheDir, ALIASES);
    expect(catalog.has("azure.firewall")).toBe(true);
    expect(catalog.has("aws.lambda")).toBe(true);
    expect(catalog.has("gcp.cloud-sql")).toBe(true);
    expect(catalog.list("azure")).toHaveLength(3);
    expect(catalog.svg("azure.firewall")).toContain("Firewalls.svg");

    const offline = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await ensureIconPacks({ cacheDir, sources, fetchFn: offline });
    expect(offline).not.toHaveBeenCalled();
  });

  it("keeps an older cached pack and warns when a newer release cannot be downloaded", async () => {
    const cacheDir = tempCache();
    const ok = vi.fn(async () => zipResponse(zipFixturePack("aws", "Icon-package_07312026")));
    await ensureIconPacks({ cacheDir, sources: [SRC("aws", "aws-q2")], fetchFn: ok as unknown as typeof fetch });
    const offline = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const warnings: string[] = [];
    await ensureIconPacks({
      cacheDir,
      sources: [SRC("aws", "aws-q3")],
      fetchFn: offline,
      onWarning: (m) => warnings.push(m),
    });
    expect(offline).toHaveBeenCalledTimes(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("aws");
    expect(warnings[0]).toContain("https://example.test/aws-q3.zip");
    expect(warnings[0]).toContain("fetch failed");
    const catalog = buildCatalog(cacheDir, ALIASES);
    expect(catalog.has("aws.lambda")).toBe(true);
    expect(existsSync(join(cacheDir, "aws", "aws-q2", ".pack.json"))).toBe(true);
  });

  it("warns when one source of a multi-source provider fails and keeps the pack that downloaded", async () => {
    const cacheDir = tempCache();
    const legacy = zipFixturePack("gcp", "google-cloud-legacy-icons");
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith("core.zip") ? new Response("busy", { status: 503 }) : zipResponse(legacy),
    );
    const warnings: string[] = [];
    await ensureIconPacks({
      cacheDir,
      sources: [SRC("gcp", "core"), SRC("gcp", "legacy")],
      fetchFn: fetchFn as unknown as typeof fetch,
      onWarning: (m) => warnings.push(m),
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("gcp");
    expect(warnings[0]).toContain("https://example.test/core.zip");
    expect(warnings[0]).toContain("HTTP 503");
    expect(existsSync(join(cacheDir, "gcp", "core"))).toBe(false);
    expect(existsSync(join(cacheDir, "gcp", "legacy", ".pack.json"))).toBe(true);
    expect(buildCatalog(cacheDir, ALIASES).list("gcp").map((e) => e.id)).toEqual([
      "gcp.bigquery",
      "gcp.cloud-run",
      "gcp.cloud-sql",
    ]);
  });

  it("leaves no pack folder or marker behind when the zip is truncated", async () => {
    const cacheDir = tempCache();
    const whole = zipFixturePack("azure", "Azure_Public_Service_Icons_V25");
    const truncated = whole.slice(0, Math.floor(whole.length / 2));
    const fetchFn = vi.fn(async () => zipResponse(truncated));
    await expect(
      ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn: fetchFn as unknown as typeof fetch }),
    ).rejects.toBeInstanceOf(IconSetupError);
    const providerDir = join(cacheDir, "azure");
    expect(existsSync(providerDir) ? readdirSync(providerDir) : []).toEqual([]);
    expect(buildCatalog(cacheDir, ALIASES).list("azure")).toEqual([]);
  });

  it("keeps absolute-path zip entries inside the pack folder", async () => {
    const cacheDir = tempCache();
    const marker = `ca-abs-entry-${process.pid}-${Date.now()}`;
    const zip = zipSync({
      [`/${marker}/evil.svg`]: new TextEncoder().encode("<svg/>"),
      "Icons/networking/10084-icon-service-Firewalls.svg": new TextEncoder().encode("<svg/>"),
    });
    const fetchFn = vi.fn(async () => zipResponse(zip));
    await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn: fetchFn as unknown as typeof fetch });
    expect(existsSync(join("/", marker))).toBe(false);
    expect(existsSync(join(cacheDir, "azure", "az", marker, "evil.svg"))).toBe(true);
  });

  it("replaces an older pack of the same provider once a newer release downloads", async () => {
    const cacheDir = tempCache();
    const first = vi.fn(async () => zipResponse(zipFixturePack("aws", "Icon-package_07312026")));
    await ensureIconPacks({ cacheDir, sources: [SRC("aws", "aws-q2")], fetchFn: first as unknown as typeof fetch });
    const newer = zipSync({
      "Architecture-Service-Icons/Arch_Compute/64/Arch_AWS-Batch_64.svg": new TextEncoder().encode("<svg/>"),
    });
    const second = vi.fn(async () => zipResponse(newer));
    await ensureIconPacks({ cacheDir, sources: [SRC("aws", "aws-q3")], fetchFn: second as unknown as typeof fetch });
    const ids = buildCatalog(cacheDir, ALIASES).list("aws").map((e) => e.id);
    expect(ids).toEqual(["aws.batch"]);
  });
});

describe("ensureIconPacks with concurrent processes", () => {
  it("leaves another process's fresh in-progress folder alone and removes abandoned ones", async () => {
    const cacheDir = tempCache();
    const providerDir = join(cacheDir, "azure");
    const fresh = join(providerDir, ".tmp-other-4242");
    const abandoned = join(providerDir, ".tmp-dead-1");
    for (const d of [fresh, abandoned]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "partial.svg"), "<svg/>");
    }
    const old = new Date(Date.now() - 11 * 60 * 1000);
    utimesSync(abandoned, old, old);
    const fetchFn = vi.fn(async () => zipResponse(zipFixturePack("azure", "Azure_Public_Service_Icons_V25")));
    await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn: fetchFn as unknown as typeof fetch });
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(abandoned)).toBe(false);
    expect(existsSync(join(providerDir, "az", ".pack.json"))).toBe(true);
  });

  it("replaces a broken pack folder by moving it aside, leaving no .old or .tmp folders behind", async () => {
    const cacheDir = tempCache();
    const broken = join(cacheDir, "azure", "az");
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, "stale.svg"), "<svg/>"); // no valid marker: not a complete pack
    const fetchFn = vi.fn(async () => zipResponse(zipFixturePack("azure", "Azure_Public_Service_Icons_V25")));
    await ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn: fetchFn as unknown as typeof fetch });
    expect(readdirSync(join(cacheDir, "azure"))).toEqual(["az"]);
    expect(existsSync(join(broken, "stale.svg"))).toBe(false);
    expect(existsSync(join(broken, ".pack.json"))).toBe(true);
  });

  it("two simultaneous installs both succeed, keep one intact pack and leave no temporary folders", async () => {
    const cacheDir = tempCache();
    const zip = zipFixturePack("azure", "Azure_Public_Service_Icons_V25");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started = 0;
    const fetchFn = vi.fn(async () => {
      if (++started === 2) release();
      await gate; // both downloads are in flight before either one unpacks
      return zipResponse(zip);
    });
    const run = () => ensureIconPacks({ cacheDir, sources: [SRC("azure", "az")], fetchFn: fetchFn as unknown as typeof fetch });
    await Promise.all([run(), run()]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(readdirSync(join(cacheDir, "azure"))).toEqual(["az"]);
    expect(buildCatalog(cacheDir, ALIASES).list("azure").length).toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(join(cacheDir, "azure", "az", ".pack.json"), "utf8")).url).toBe(SRC("azure", "az").url);
  });
});

describe("cli setup-icons", () => {
  it("downloads into --cache-dir and prints icon counts per provider", async () => {
    const cacheDir = tempCache();
    const byProvider: Record<string, Uint8Array> = {
      azure: zipFixturePack("azure", "Azure_Public_Service_Icons_V25"),
      aws: zipFixturePack("aws", "Icon-package_07312026"),
      gcp: zipFixturePack("gcp", "google-cloud-legacy-icons"),
    };
    const sources = loadSources();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const s = sources.find((x) => x.url === String(url));
        return zipResponse(byProvider[s!.provider]);
      }),
    );
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((s?: unknown) => {
      out.push(String(s));
    });
    expect(await main(["setup-icons", "--cache-dir", cacheDir])).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(cacheDir);
    expect(text).toMatch(/azure\D+3\b/);
  });

  it("exits 3 with the setup-icons hint when offline and uncached", async () => {
    const cacheDir = tempCache();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err: string[] = [];
    vi.spyOn(console, "error").mockImplementation((s?: unknown) => {
      err.push(String(s));
    });
    expect(await main(["setup-icons", "--cache-dir", cacheDir])).toBe(3);
    expect(err.join("\n")).toContain("setup-icons");
  });

  it("prints one warning line per failed source when cached icons are used instead", async () => {
    const cacheDir = tempCache();
    const sources = loadSources();
    const byProvider: Record<string, Uint8Array> = {
      azure: zipFixturePack("azure", "Azure_Public_Service_Icons_V25"),
      aws: zipFixturePack("aws", "Icon-package_07312026"),
      gcp: zipFixturePack("gcp", "google-cloud-legacy-icons"),
    };
    const gcpUrls = sources.filter((s) => s.provider === "gcp").map((s) => s.url);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url) === gcpUrls[0]) throw new TypeError("fetch failed");
        return zipResponse(byProvider[sources.find((x) => x.url === String(url))!.provider]);
      }),
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    const warned: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((s?: unknown) => {
      warned.push(String(s));
    });
    expect(await main(["setup-icons", "--cache-dir", cacheDir])).toBe(0);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("gcp");
    expect(warned[0]).toContain(gcpUrls[0]);
  });

  it("rejects --cache-dir without a value", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["setup-icons", "--cache-dir"])).toBe(2);
  });
});
