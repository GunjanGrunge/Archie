import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

export interface IconSource {
  provider: "azure" | "aws" | "gcp";
  /** Identifies the entry for overrides (provider + name); defaults to the provider name. */
  name?: string;
  url: string;
  format: "zip";
  licenceUrl: string;
}

export class IconSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IconSetupError";
  }
}

/** A bad icon-sources override file (unreadable, not JSON, wrong shape, or a URL that is not https). */
export class IconSourcesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IconSourcesError";
  }
}

/** Default time a single download may take (ms); `CLOUD_ARCHITECT_FETCH_TIMEOUT_MS` overrides it. */
export const DEFAULT_FETCH_TIMEOUT_MS = 120_000;

/** How long a failed download is not retried by commands other than `setup-icons` (ms). */
const RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000;
const FAILURE_FILE = ".download-failed.json";

/** Where a user-level override file lives: inside the cache folder. */
export const OVERRIDE_FILE = "icon-sources.json";

/** In-progress unpack folders of other processes are left alone until they are this old (ms). */
const STALE_TMP_MS = 10 * 60 * 1000;

/** Marker written inside a pack folder once it is fully unpacked. */
const MARKER = ".pack.json";

const PROVIDERS = ["azure", "aws", "gcp"] as const;
export type CloudName = (typeof PROVIDERS)[number];

/** The download sources shipped with the renderer (src/icons/sources.json). */
export function shippedSources(): IconSource[] {
  const path = fileURLToPath(new URL("./sources.json", import.meta.url));
  return JSON.parse(readFileSync(path, "utf8")) as IconSource[];
}

const sourceName = (s: IconSource) => s.name ?? s.provider;

function readOverrides(path: string, base: IconSource[]): IconSource[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new IconSourcesError(
      `Cannot use the icon sources file "${path}": ${code === "ENOENT" ? "file not found" : (err as Error).message.split("\n")[0]}`,
    );
  }
  if (!Array.isArray(raw)) throw new IconSourcesError(`The icon sources file "${path}" must be a JSON array like src/icons/sources.json.`);
  return raw.map((e, i) => {
    const o = (typeof e === "object" && e !== null ? e : {}) as Record<string, unknown>;
    const where = `entry ${i} of "${path}"`;
    if (!PROVIDERS.includes(o.provider as CloudName)) throw new IconSourcesError(`${where}: "provider" must be azure, aws or gcp.`);
    if (typeof o.url !== "string") throw new IconSourcesError(`${where}: "url" must be a string.`);
    let parsed: URL;
    try {
      parsed = new URL(o.url);
    } catch {
      throw new IconSourcesError(`${where}: "${o.url}" is not a valid URL.`);
    }
    if (parsed.protocol !== "https:") throw new IconSourcesError(`${where}: only https URLs are accepted, got "${o.url}".`);
    if (o.format !== undefined && o.format !== "zip") throw new IconSourcesError(`${where}: "format" must be "zip".`);
    const provider = o.provider as CloudName;
    const fallbackLicence = base.find((b) => b.provider === provider)?.licenceUrl ?? "";
    const licenceUrl = typeof o.licenceUrl === "string" ? o.licenceUrl : fallbackLicence;
    return { provider, name: typeof o.name === "string" ? o.name : provider, url: o.url, format: "zip", licenceUrl } satisfies IconSource;
  });
}

/**
 * The download sources: the ones shipped with the renderer, with entries replaced (same provider and
 * name) or added from override files: first `<cacheDir>/icon-sources.json`, then the file named by the
 * environment variable `CLOUD_ARCHITECT_ICON_SOURCES` (which wins). Override URLs must be https.
 */
export function loadSources(cacheDir?: string, env: NodeJS.ProcessEnv = process.env): IconSource[] {
  const result = shippedSources();
  const files: string[] = [];
  if (cacheDir && existsSync(join(cacheDir, OVERRIDE_FILE))) files.push(join(cacheDir, OVERRIDE_FILE));
  if (env.CLOUD_ARCHITECT_ICON_SOURCES) files.push(env.CLOUD_ARCHITECT_ICON_SOURCES);
  for (const file of files) {
    for (const o of readOverrides(file, result)) {
      const at = result.findIndex((r) => r.provider === o.provider && sourceName(r) === sourceName(o));
      if (at === -1) result.push(o);
      else result[at] = o;
    }
  }
  return result;
}

/**
 * Per-user cache folder for downloaded icon packs:
 * Windows `%LOCALAPPDATA%\cloud-architect\icons`, macOS `~/Library/Caches/cloud-architect/icons`,
 * elsewhere `$XDG_CACHE_HOME/cloud-architect/icons` or `~/.cache/cloud-architect/icons`.
 * The arguments exist so every platform can be tested from any host.
 */
export function defaultCacheDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === "win32") {
    return win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), "cloud-architect", "icons");
  }
  if (platform === "darwin") return posix.join(home, "Library", "Caches", "cloud-architect", "icons");
  return posix.join(env.XDG_CACHE_HOME || posix.join(home, ".cache"), "cloud-architect", "icons");
}

/** Folder name for a pack: the zip's file name without `.zip`, made filesystem-safe. */
export function packName(url: string): string {
  const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "pack";
  return last.replace(/\.zip$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_") || "pack";
}

function readMarker(dir: string): { url?: string; manual?: boolean } | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, MARKER), "utf8")) as { url?: string; manual?: boolean };
  } catch {
    return undefined;
  }
}

function isComplete(dir: string, url: string): boolean {
  return readMarker(dir)?.url === url;
}

/** Pack folders of a provider that finished unpacking (any release). */
function completePacks(providerDir: string): string[] {
  if (!existsSync(providerDir)) return [];
  return readdirSync(providerDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && existsSync(join(providerDir, e.name, MARKER)))
    .map((e) => e.name);
}

/** Whether the provider has a pack the user installed from a zip file (`setup-icons --from-zip`). */
function hasManualPack(providerDir: string): boolean {
  return completePacks(providerDir).some((name) => readMarker(join(providerDir, name))?.manual === true);
}

/** Cloud providers that have at least one installed pack in `cacheDir`. */
export function installedProviders(cacheDir: string): CloudName[] {
  return PROVIDERS.filter((p) => completePacks(join(cacheDir, p)).length > 0);
}

/** Safe relative path segments for a zip entry, or undefined for entries that must not be extracted. */
function svgEntrySegments(name: string): string[] | undefined {
  const segments = name.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
  const base = segments[segments.length - 1];
  if (!base || !/\.svg$/i.test(base) || base.startsWith(".")) return undefined;
  if (segments.some((s) => s === ".." || s === "__MACOSX" || s.includes(":"))) return undefined;
  return segments;
}

/** Timeout for one download, from the environment (a positive number of milliseconds) or the default. */
export function fetchTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.CLOUD_ARCHITECT_FETCH_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FETCH_TIMEOUT_MS;
}

const PROXY_NOTE =
  "The proxy variables (HTTP_PROXY, HTTPS_PROXY) are not honoured by this tool. Behind a proxy, or when a URL has changed, " +
  "download the vendor's zip in a browser and install it with `cloud-architect setup-icons --from-zip <azure|aws|gcp> <file.zip>`.";

async function download(fetchFn: typeof fetch, url: string, timeoutMs: number): Promise<Uint8Array> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new Error(
          `timed out after ${Math.round(timeoutMs / 1000)} s (set CLOUD_ARCHITECT_FETCH_TIMEOUT_MS to a larger number of milliseconds to wait longer)`,
        ),
      );
    }, timeoutMs);
  });
  try {
    const work = (async () => {
      const res = await fetchFn(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    })();
    work.catch(() => {}); // when the timeout wins, the abandoned download must not become an unhandled rejection
    return await Promise.race([work, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

function unpackSvgs(zip: Uint8Array, dest: string): number {
  const files = unzipSync(zip, { filter: (f) => svgEntrySegments(f.name) !== undefined });
  let count = 0;
  for (const [name, data] of Object.entries(files)) {
    const segments = svgEntrySegments(name);
    if (!segments) continue;
    const target = join(dest, ...segments);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, data);
    count++;
  }
  if (count === 0) throw new Error("the archive contained no SVG icons");
  return count;
}

/**
 * Unpacks the SVGs of `zip` into a temporary folder, writes the marker, and swaps the folder into
 * `<providerDir>/<name>` without a window where the pack is missing. `isSame` tells whether a folder that
 * appears meanwhile (another process finishing the same pack) is already the wanted one.
 */
function installPack(providerDir: string, name: string, zip: Uint8Array, marker: Record<string, unknown>, isSame: (dir: string) => boolean): void {
  const dir = join(providerDir, name);
  const tmp = join(providerDir, `.tmp-${name}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    unpackSvgs(zip, tmp);
    writeFileSync(join(tmp, MARKER), JSON.stringify({ ...marker, installedAt: new Date().toISOString() }));
    if (isSame(dir)) {
      // Another process finished this pack while we were unpacking: keep theirs.
      rmSync(tmp, { recursive: true, force: true });
      return;
    }
    let aside: string | undefined;
    if (existsSync(dir)) {
      aside = `${dir}.old-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        renameSync(dir, aside);
      } catch {
        aside = undefined; // already moved by someone else
      }
    }
    try {
      renameSync(tmp, dir);
    } catch (err) {
      if (!isSame(dir)) throw err;
      rmSync(tmp, { recursive: true, force: true }); // lost the race to a concurrent finisher
    }
    if (aside) rmSync(aside, { recursive: true, force: true });
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Installs a vendor zip downloaded by hand (`setup-icons --from-zip`) through the same safe unpack path
 * as a download: only SVG entries, no path escapes, atomic swap. The marker records the file name instead
 * of a URL and `manual: true`, so later runs do not try to download that provider again. For a provider
 * with a single source, its other packs (older releases) are removed afterwards.
 * @returns the pack folder name and how many SVG icons it holds
 */
export function installPackFromZip(opts: {
  cacheDir: string;
  provider: CloudName;
  zip: Uint8Array;
  fileName: string;
  licenceUrl: string;
  replaceOthers: boolean;
}): { name: string; icons: number } {
  const providerDir = join(opts.cacheDir, opts.provider);
  mkdirSync(providerDir, { recursive: true });
  const name = opts.fileName.replace(/^.*[\\/]/, "").replace(/\.zip$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "") || "pack";
  const marker = { file: opts.fileName.replace(/^.*[\\/]/, ""), manual: true, licenceUrl: opts.licenceUrl };
  installPack(providerDir, name, opts.zip, marker, () => false); // a manual install always replaces
  if (opts.replaceOthers) {
    for (const other of completePacks(providerDir)) if (other !== name) rmSync(join(providerDir, other), { recursive: true, force: true });
  }
  return { name, icons: countSvgs(join(providerDir, name)) };
}

function countSvgs(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += countSvgs(join(dir, e.name));
    else if (/\.svg$/i.test(e.name)) n++;
  }
  return n;
}

function readFailures(cacheDir: string): Record<string, number> {
  try {
    return JSON.parse(readFileSync(join(cacheDir, FAILURE_FILE), "utf8")) as Record<string, number>;
  } catch {
    return {};
  }
}

function writeFailures(cacheDir: string, failures: Record<string, number>): void {
  try {
    mkdirSync(cacheDir, { recursive: true });
    if (Object.keys(failures).length === 0) rmSync(join(cacheDir, FAILURE_FILE), { force: true });
    else writeFileSync(join(cacheDir, FAILURE_FILE), JSON.stringify(failures));
  } catch {
    // the failure memory is a convenience only
  }
}

/**
 * Downloads and unpacks every source whose pack is not cached yet, into
 * `<cacheDir>/<provider>/<pack name>/`. Only SVG files are kept. Once all of a
 * provider's current packs are present, older releases of that provider are removed.
 *
 * A failed download never stops the others: every failed source is reported once through `onWarning`
 * (provider, URL, reason, and what is still available), and the run carries on. An IconSetupError is
 * thrown only when, after all attempts, NO icon pack at all is installed. A provider with a pack the user
 * installed from a zip (`manual`) is not downloaded unless `replaceManual` is set.
 * With `skipRecentFailures`, a source whose download failed in the last 10 minutes is not retried
 * (so a blocked network does not cost a full timeout in every command).
 */
export async function ensureIconPacks(opts: {
  cacheDir: string;
  sources: IconSource[];
  fetchFn?: typeof fetch;
  onWarning?: (message: string) => void;
  timeoutMs?: number;
  replaceManual?: boolean;
  skipRecentFailures?: boolean;
}): Promise<void> {
  const { cacheDir, sources } = opts;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? fetchTimeoutMs();
  const failed: { provider: string; url: string; reason: string }[] = [];
  const memory = readFailures(cacheDir);
  let memoryChanged = false;

  for (const provider of [...new Set(sources.map((s) => s.provider))]) {
    const providerDir = join(cacheDir, provider);
    if (!opts.replaceManual && hasManualPack(providerDir)) continue; // the user's own pack is kept as it is
    const wanted = sources.filter((s) => s.provider === provider);
    const providerFailures: { url: string; reason: string }[] = [];

    for (const source of wanted) {
      const name = packName(source.url);
      const dir = join(providerDir, name);
      if (isComplete(dir, source.url)) continue;
      const lastFailure = memory[source.url];
      if (opts.skipRecentFailures && lastFailure !== undefined && Date.now() - lastFailure < RETRY_AFTER_FAILURE_MS) {
        providerFailures.push({ url: source.url, reason: "the last download attempt failed minutes ago and is not retried yet; run `cloud-architect setup-icons` to try again now" });
        continue;
      }
      try {
        const zip = await download(fetchFn, source.url, timeoutMs);
        installPack(providerDir, name, zip, { url: source.url, licenceUrl: source.licenceUrl }, (d) => isComplete(d, source.url));
        if (memory[source.url] !== undefined) {
          delete memory[source.url];
          memoryChanged = true;
        }
      } catch (err) {
        providerFailures.push({ url: source.url, reason: err instanceof Error ? err.message : String(err) });
        memory[source.url] = Date.now();
        memoryChanged = true;
      }
    }

    if (providerFailures.length > 0) {
      const installed = completePacks(providerDir);
      for (const f of providerFailures) {
        failed.push({ provider, ...f });
        opts.onWarning?.(
          `Warning: could not download the ${provider} icon pack ${f.url} (${f.reason}); ` +
            (installed.length > 0
              ? `continuing with the ${provider} icons already cached (${installed.join(", ")}), which may be incomplete or out of date.`
              : `no ${provider} icons are installed, so diagrams that use them will report them as unknown. ${PROXY_NOTE}`),
        );
      }
    } else {
      const keep = new Set(wanted.map((s) => packName(s.url)));
      for (const entry of existsSync(providerDir) ? readdirSync(providerDir) : []) {
        if (keep.has(entry)) continue;
        const path = join(providerDir, entry);
        if (entry.startsWith(".tmp-")) {
          // Possibly another process unpacking right now: only remove leftovers that are clearly abandoned.
          try {
            if (Date.now() - statSync(path).mtimeMs < STALE_TMP_MS) continue;
          } catch {
            continue;
          }
        }
        rmSync(path, { recursive: true, force: true });
      }
    }
  }
  if (memoryChanged) writeFailures(cacheDir, memory);

  if (failed.length > 0 && installedProviders(cacheDir).length === 0) {
    throw new IconSetupError(
      `Could not download the official cloud icon packs and no cached copy exists in "${cacheDir}".\n` +
        failed.map((f) => `  - ${f.provider} from ${f.url}: ${f.reason}`).join("\n") +
        "\nConnect to the internet and run `cloud-architect setup-icons` once; after that, rendering works offline.\n" +
        PROXY_NOTE,
    );
  }
}
