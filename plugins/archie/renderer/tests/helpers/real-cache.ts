import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultCacheDir } from "../../src/icons/fetch.js";

const here = dirname(fileURLToPath(import.meta.url));
// tests/helpers -> tests -> renderer -> plugins/archie -> plugins -> repository root
const repoRoot = resolve(here, "..", "..", "..", "..", "..");

/** The maintainer's local, git-ignored copy of the real packs. */
export const MAINTAINER_CACHE = join(repoRoot, ".superpowers", "sdd", "2026-12-09-solution-architecture-plugin", "icon-cache");

const PROVIDERS = ["azure", "aws", "gcp"] as const;

/** True when the folder holds a non-empty pack folder for each of azure, aws and gcp. */
export function isCompleteCache(dir: string): boolean {
  try {
    return PROVIDERS.every((p) => {
      const d = join(dir, p);
      return existsSync(d) && statSync(d).isDirectory() && readdirSync(d).length > 0;
    });
  } catch {
    return false;
  }
}

export interface RealCacheOptions {
  env?: NodeJS.ProcessEnv;
  /** Replaces the CLI's default cache dir (for unit tests). */
  defaultDir?: string;
  /** Replaces the maintainer's local cache folder (for unit tests). */
  maintainerDir?: string;
}

/**
 * Finds a complete cache of the real official icon packs, for the tests that compare against them.
 * Candidates, first complete one wins: (1) env ARCHIE_REAL_ICON_CACHE, (2) the CLI's default cache dir,
 * (3) the maintainer's git-ignored .superpowers icon-cache. `ARCHIE_REAL_ICON_CACHE=none` disables all
 * candidates (used to check that the suite is green and skips these tests without the packs).
 */
export function realIconCache(opts: RealCacheOptions = {}): string | undefined {
  const env = opts.env ?? process.env;
  const fromEnv = env.ARCHIE_REAL_ICON_CACHE;
  if (fromEnv === "none") return undefined;
  const candidates = [
    fromEnv,
    opts.defaultDir ?? defaultCacheDir(process.platform, env),
    opts.maintainerDir ?? MAINTAINER_CACHE,
  ];
  for (const c of candidates) if (c && isCompleteCache(c)) return c;
  return undefined;
}
