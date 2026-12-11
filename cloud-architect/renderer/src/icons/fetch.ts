import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

export interface IconSource {
  provider: "azure" | "aws" | "gcp";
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

/** In-progress unpack folders of other processes are left alone until they are this old (ms). */
const STALE_TMP_MS = 10 * 60 * 1000;

/** Marker written inside a pack folder once it is fully unpacked. */
const MARKER = ".pack.json";

/** The official download sources shipped with the renderer (src/icons/sources.json). */
export function loadSources(): IconSource[] {
  const path = fileURLToPath(new URL("./sources.json", import.meta.url));
  return JSON.parse(readFileSync(path, "utf8")) as IconSource[];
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

function isComplete(dir: string, url: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(dir, MARKER), "utf8")) as { url?: string }).url === url;
  } catch {
    return false;
  }
}

/** Pack folders of a provider that finished unpacking (any release). */
function completePacks(providerDir: string): string[] {
  if (!existsSync(providerDir)) return [];
  return readdirSync(providerDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && existsSync(join(providerDir, e.name, MARKER)))
    .map((e) => e.name);
}

/** Safe relative path segments for a zip entry, or undefined for entries that must not be extracted. */
function svgEntrySegments(name: string): string[] | undefined {
  const segments = name.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
  const base = segments[segments.length - 1];
  if (!base || !/\.svg$/i.test(base) || base.startsWith(".")) return undefined;
  if (segments.some((s) => s === ".." || s === "__MACOSX" || s.includes(":"))) return undefined;
  return segments;
}

async function download(fetchFn: typeof fetch, url: string): Promise<Uint8Array> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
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
 * Downloads and unpacks every source whose pack is not cached yet, into
 * `<cacheDir>/<provider>/<pack name>/`. Only SVG files are kept. Once all of a
 * provider's current packs are present, older releases of that provider are removed.
 * A failed download is tolerated when the provider still has another cached pack (an older
 * release, or another of its current sources); each such failure is reported once through
 * `onWarning`, naming the provider and URL. With no cached pack at all for that provider, an
 * IconSetupError tells the user to connect and run `setup-icons`.
 */
export async function ensureIconPacks(opts: {
  cacheDir: string;
  sources: IconSource[];
  fetchFn?: typeof fetch;
  onWarning?: (message: string) => void;
}): Promise<void> {
  const { cacheDir, sources } = opts;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const failures: string[] = [];

  for (const provider of [...new Set(sources.map((s) => s.provider))]) {
    const providerDir = join(cacheDir, provider);
    const wanted = sources.filter((s) => s.provider === provider);
    const providerFailures: { url: string; reason: string }[] = [];

    for (const source of wanted) {
      const name = packName(source.url);
      const dir = join(providerDir, name);
      if (isComplete(dir, source.url)) continue;
      const tmp = join(providerDir, `.tmp-${name}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
      try {
        const zip = await download(fetchFn, source.url);
        rmSync(tmp, { recursive: true, force: true });
        mkdirSync(tmp, { recursive: true });
        unpackSvgs(zip, tmp);
        writeFileSync(
          join(tmp, MARKER),
          JSON.stringify({ url: source.url, licenceUrl: source.licenceUrl, installedAt: new Date().toISOString() }),
        );
        if (isComplete(dir, source.url)) {
          // Another process finished this pack while we were unpacking: keep theirs.
          rmSync(tmp, { recursive: true, force: true });
          continue;
        }
        // Swap without a window where the pack is missing: move an existing (older or broken) folder aside first.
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
          if (!isComplete(dir, source.url)) throw err;
          rmSync(tmp, { recursive: true, force: true }); // lost the race to a concurrent finisher
        }
        if (aside) rmSync(aside, { recursive: true, force: true });
      } catch (err) {
        rmSync(tmp, { recursive: true, force: true });
        providerFailures.push({ url: source.url, reason: err instanceof Error ? err.message : String(err) });
      }
    }

    if (providerFailures.length > 0) {
      const installed = completePacks(providerDir);
      for (const f of providerFailures) {
        if (installed.length === 0) failures.push(`${provider} from ${f.url}: ${f.reason}`);
        else
          opts.onWarning?.(
            `Warning: could not download the ${provider} icon pack ${f.url} (${f.reason}); ` +
              `continuing with the ${provider} icons already cached (${installed.join(", ")}), which may be incomplete or out of date.`,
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

  if (failures.length > 0) {
    throw new IconSetupError(
      `Could not download the official cloud icon packs and no cached copy exists in "${cacheDir}".\n` +
        failures.map((f) => `  - ${f}`).join("\n") +
        "\nConnect to the internet and run `cloud-architect setup-icons` once; after that, rendering works offline.",
    );
  }
}
