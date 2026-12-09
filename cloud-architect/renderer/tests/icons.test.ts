import { describe, it, expect, vi, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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
    for (const id of ["generic.user", "generic.internet", "onprem.datacenter"]) {
      expect(catalog.has(id)).toBe(true);
      expect(catalog.svg(id)).toMatch(/^<svg[\s\S]*<\/svg>$/);
    }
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

  it("keeps an older cached pack when a newer release cannot be downloaded", async () => {
    const cacheDir = tempCache();
    const ok = vi.fn(async () => zipResponse(zipFixturePack("aws", "Icon-package_07312026")));
    await ensureIconPacks({ cacheDir, sources: [SRC("aws", "aws-q2")], fetchFn: ok as unknown as typeof fetch });
    const offline = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await ensureIconPacks({ cacheDir, sources: [SRC("aws", "aws-q3")], fetchFn: offline });
    expect(offline).toHaveBeenCalledTimes(1);
    expect(buildCatalog(cacheDir, ALIASES).has("aws.lambda")).toBe(true);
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

  it("exits 1 with the setup-icons hint when offline and uncached", async () => {
    const cacheDir = tempCache();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err: string[] = [];
    vi.spyOn(console, "error").mockImplementation((s?: unknown) => {
      err.push(String(s));
    });
    expect(await main(["setup-icons", "--cache-dir", cacheDir])).toBe(1);
    expect(err.join("\n")).toContain("setup-icons");
  });

  it("rejects --cache-dir without a value", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["setup-icons", "--cache-dir"])).toBe(2);
  });
});
