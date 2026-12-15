import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider } from "../schema.js";

export interface IconEntry {
  id: string;
  provider: Provider;
  label: string;
  file: string;
}

export interface IconCatalog {
  resolve(idOrAlias: string): IconEntry | undefined;
  has(id: string): boolean;
  svg(id: string): string;
  list(provider?: Provider): IconEntry[];
}

type CloudProvider = "azure" | "aws" | "gcp";
const CLOUDS: CloudProvider[] = ["azure", "aws", "gcp"];

/** Path of the aliases file shipped with the renderer (src/icons/aliases.json). */
export function defaultAliasesPath(): string {
  return fileURLToPath(new URL("./aliases.json", import.meta.url));
}

// ---------------------------------------------------------------------------
// Built-in neutral shapes (original drawings, not vendor artwork).

const BUILTIN: { id: string; provider: Provider; label: string; svg: string }[] = [
  {
    id: "generic.user",
    provider: "generic",
    label: "User",
    svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
      '<circle cx="32" cy="20" r="11" fill="#5f6b7a"/>' +
      '<path d="M10 56c0-12.2 9.8-22 22-22s22 9.8 22 22z" fill="#5f6b7a"/>' +
      "</svg>",
  },
  {
    id: "generic.internet",
    provider: "generic",
    label: "Internet",
    svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" stroke="#5f6b7a" stroke-width="3">' +
      '<circle cx="32" cy="32" r="24"/>' +
      '<ellipse cx="32" cy="32" rx="10" ry="24"/>' +
      '<path d="M8 32h48M12 20h40M12 44h40"/>' +
      "</svg>",
  },
  {
    id: "onprem.datacenter",
    provider: "onprem",
    label: "Datacenter",
    svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
      '<path d="M6 58V22L32 8l26 14v36z" fill="#e6e9ed" stroke="#5f6b7a" stroke-width="3" stroke-linejoin="round"/>' +
      '<rect x="16" y="26" width="32" height="8" rx="1" fill="#5f6b7a"/>' +
      '<rect x="16" y="37" width="32" height="8" rx="1" fill="#5f6b7a"/>' +
      '<rect x="16" y="48" width="32" height="8" rx="1" fill="#5f6b7a"/>' +
      '<circle cx="21" cy="30" r="1.5" fill="#7ed321"/><circle cx="21" cy="41" r="1.5" fill="#7ed321"/>' +
      '<circle cx="21" cy="52" r="1.5" fill="#7ed321"/>' +
      "</svg>",
  },
  {
    id: "generic.service",
    provider: "generic",
    label: "Service",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect x=\"8\" y=\"8\" width=\"48\" height=\"48\" rx=\"10\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><circle cx=\"32\" cy=\"32\" r=\"10\" fill=\"#5f6b7a\"/><circle cx=\"32\" cy=\"32\" r=\"4\" fill=\"#e6e9ed\"/></svg>",
  },
  {
    id: "generic.database",
    provider: "generic",
    label: "Database",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><path d=\"M10 14v36c0 5 9.8 9 22 9s22-4 22-9V14\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><ellipse cx=\"32\" cy=\"14\" rx=\"22\" ry=\"8\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><path d=\"M10 28c0 5 9.8 9 22 9s22-4 22-9M10 40c0 5 9.8 9 22 9s22-4 22-9\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"3\"/></svg>",
  },
  {
    id: "generic.server",
    provider: "generic",
    label: "Server",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect x=\"10\" y=\"8\" width=\"44\" height=\"20\" rx=\"3\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><rect x=\"10\" y=\"36\" width=\"44\" height=\"20\" rx=\"3\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><circle cx=\"18\" cy=\"18\" r=\"2.5\" fill=\"#5f6b7a\"/><circle cx=\"18\" cy=\"46\" r=\"2.5\" fill=\"#5f6b7a\"/><path d=\"M28 18h18M28 46h18\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linecap=\"round\"/></svg>",
  },
  {
    id: "generic.storage",
    provider: "generic",
    label: "Storage",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><path d=\"M8 24h48v28a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4z\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linejoin=\"round\"/><path d=\"M8 24l5-14h38l5 14\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linejoin=\"round\"/><path d=\"M24 36h16\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linecap=\"round\"/></svg>",
  },
  {
    id: "generic.network",
    provider: "generic",
    label: "Network",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><path d=\"M32 16v14M32 30L14 46M32 30l18 16\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linecap=\"round\"/><circle cx=\"32\" cy=\"12\" r=\"7\" fill=\"#5f6b7a\"/><circle cx=\"14\" cy=\"50\" r=\"7\" fill=\"#5f6b7a\"/><circle cx=\"50\" cy=\"50\" r=\"7\" fill=\"#5f6b7a\"/></svg>",
  },
  {
    id: "generic.security",
    provider: "generic",
    label: "Security",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><path d=\"M32 6l20 7v16c0 14-8.5 23-20 29C20.500 52 12 43 12 29V13z\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linejoin=\"round\"/><path d=\"M22 31l7 7 13-14\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>",
  },
  {
    id: "generic.queue",
    provider: "generic",
    label: "Message queue",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect x=\"6\" y=\"22\" width=\"14\" height=\"20\" rx=\"2\" fill=\"#5f6b7a\"/><rect x=\"25\" y=\"22\" width=\"14\" height=\"20\" rx=\"2\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><path d=\"M46 32h12M53 26l6 6-6 6\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>",
  },
  {
    id: "generic.monitor",
    provider: "generic",
    label: "Monitoring",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect x=\"6\" y=\"10\" width=\"52\" height=\"36\" rx=\"4\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><path d=\"M12 36l10-10 8 6 10-14 12 12\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M24 56h16M32 46v10\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linecap=\"round\"/></svg>",
  },
  {
    id: "generic.api",
    provider: "generic",
    label: "API",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><path d=\"M24 12c-6 0-8 3-8 8v6c0 4-2 6-6 6 4 0 6 2 6 6v6c0 5 2 8 8 8M40 12c6 0 8 3 8 8v6c0 4 2 6 6 6-4 0-6 2-6 6v6c0 5-2 8-8 8\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"3.500\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><circle cx=\"32\" cy=\"32\" r=\"3\" fill=\"#5f6b7a\"/></svg>",
  },
  {
    id: "generic.container",
    provider: "generic",
    label: "Container",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><path d=\"M32 6l22 12v28L32 58 10 46V18z\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linejoin=\"round\"/><path d=\"M10 18l22 12 22-12M32 30v28\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linejoin=\"round\"/></svg>",
  },
  {
    id: "generic.function",
    provider: "generic",
    label: "Function",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect x=\"8\" y=\"8\" width=\"48\" height=\"48\" rx=\"10\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><path d=\"M36 14L22 34h10l-4 16 14-20H32z\" fill=\"#5f6b7a\"/></svg>",
  },
  {
    id: "onprem.server",
    provider: "onprem",
    label: "Server",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect x=\"16\" y=\"6\" width=\"32\" height=\"52\" rx=\"3\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><path d=\"M22 18h20M22 28h20M22 38h20\" stroke=\"#5f6b7a\" stroke-width=\"3\" stroke-linecap=\"round\"/><circle cx=\"26\" cy=\"49\" r=\"2.500\" fill=\"#7ed321\"/><circle cx=\"34\" cy=\"49\" r=\"2.500\" fill=\"#5f6b7a\"/></svg>",
  },
  {
    id: "onprem.firewall",
    provider: "onprem",
    label: "Firewall",
    svg:
      "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect x=\"6\" y=\"12\" width=\"52\" height=\"40\" rx=\"3\" fill=\"#e6e9ed\" stroke=\"#5f6b7a\" stroke-width=\"3\"/><path d=\"M6 25.300h52M6 38.700h52M22 12v13.300M42 12v13.300M32 25.300v13.400M14 38.700V52M32 38.700V52M50 38.700V52\" fill=\"none\" stroke=\"#5f6b7a\" stroke-width=\"3\"/></svg>",
  },
];

// ---------------------------------------------------------------------------
// File name -> icon id rules.
//
// An id is `<provider>.<kebab-name>`. The name comes from the SVG file name with vendor noise removed:
//   1. Skipped entirely: anything under `__MACOSX/`, dot-files (`._x.svg`), non-SVG files, and AWS
//      category icons (`Arch-Category_*`), which are not services.
//   2. Google 2025 packs keep each product in `<Product Name>/SVG/<File>-512-color[-rgb].svg`; when the
//      parent folder is `SVG` the grandparent folder ("Cloud Run") is the name and 512 is the size.
//   3. Otherwise the file name (without `.svg`) is used, after removing
//        - Azure numeric prefixes such as `10084-icon-service-` (also `030777508 -icon-service-`),
//        - AWS `Arch_` and `Res_` prefixes,
//        - AWS size and theme suffixes `_16|_32|_48|_64` and `_Light|_Dark` (in any order),
//        - a `-<size>-color[-rgb]` suffix.
//   4. kebab-case: lower-case, every run of other characters becomes `-` (`Operation-Log-(Classic)` ->
//      `operation-log-classic`, `cloud_run` -> `cloud-run`). CamelCase words are not split, so product
//      names such as CloudFront or BigQuery stay one word.
//   5. Short form: one redundant brand prefix is dropped (azure: `azure-`, `microsoft-`; aws: `amazon-`,
//      `aws-`; gcp: `google-cloud-`). Azure files use plural portal resource-type names
//      (`Firewalls`, `Virtual-Networks`), so for Azure the last word is made singular
//      (`firewalls` -> `firewall`, `data-factories` -> `data-factory`, `event-grid-topics` ->
//      `event-grid-topic`), except for words that are not plurals (Kubernetes, Analytics, Insights,
//      Status, Redis, RTOS, DevOps, ...).
//   6. Duplicates: files with the same kebab name (same icon in several size or category folders, or in
//      two packs) collapse to one entry, preferring the largest size, then non-Dark variants, then the
//      first path in plain string order.
//   7. Collisions: when two different names would get the same short form (`Private-Link-Service` and
//      `Private-Link-Services`, or `Azure-SQL` and `SQL`), each keeps its full kebab name instead.

const BRAND_PREFIXES: Record<CloudProvider, string[]> = {
  azure: ["azure-", "microsoft-"],
  aws: ["amazon-", "aws-"],
  gcp: ["google-cloud-"],
};

/** Last words that end in "s" but are not plurals. */
const NOT_PLURAL = ["kubernetes", "windows", "ops", "databricks", "insights", "applens", "ceres", "series", "news"];
/** Plurals the general rules below would miss. */
const PLURAL_OVERRIDES: Record<string, string> = { topics: "topic", apis: "api" };

function singular(word: string): string {
  if (PLURAL_OVERRIDES[word]) return PLURAL_OVERRIDES[word];
  if (word.length < 4 || NOT_PLURAL.some((w) => word.endsWith(w))) return word;
  if (/(ss|us|is|os|ics)$/.test(word)) return word;
  if (/ies$/.test(word)) return word.slice(0, -3) + "y";
  if (/(sses|shes|ches|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

const kebab = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

function shortName(provider: CloudProvider, full: string): string {
  let name = full;
  const prefix = BRAND_PREFIXES[provider].find((p) => name.startsWith(p) && name.length > p.length);
  if (prefix) name = name.slice(prefix.length);
  if (provider === "azure") {
    const words = name.split("-");
    words[words.length - 1] = singular(words[words.length - 1]);
    name = words.join("-");
  }
  return name;
}

function labelFor(name: string): string {
  const spaced = name.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (spaced !== spaced.toLowerCase()) return spaced;
  return spaced.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

interface Candidate {
  file: string;
  name: string;
  full: string;
  size: number;
  dark: boolean;
}

function parsePath(file: string): Candidate | undefined {
  const segments = file.split(/[\\/]+/).filter(Boolean);
  const base = segments[segments.length - 1];
  if (!base || base.startsWith(".") || !/\.svg$/i.test(base) || segments.includes("__MACOSX")) return undefined;
  let stem = base.slice(0, -4);
  if (stem.startsWith("Arch-Category_")) return undefined;

  let size = 0;
  let dark = false;
  const colorSize = stem.match(/-(\d+)-color(?:-rgb)?$/i);
  if (colorSize) {
    size = Number(colorSize[1]);
    stem = stem.slice(0, colorSize.index);
  }

  let name: string;
  if (segments.length >= 3 && segments[segments.length - 2] === "SVG") {
    name = segments[segments.length - 3];
  } else {
    name = stem.replace(/^\d+\s*-icon-service-/i, "").replace(/^(Arch|Res)_/, "");
    for (let m; (m = name.match(/_(16|32|48|64|Light|Dark)$/)); ) {
      if (m[1] === "Dark") dark = true;
      else if (m[1] !== "Light") size = Math.max(size, Number(m[1]));
      name = name.slice(0, m.index);
    }
  }
  const full = kebab(name);
  return full ? { file, name, full, size, dark } : undefined;
}

const better = (a: Candidate, b: Candidate) =>
  a.size !== b.size ? a.size > b.size : a.dark !== b.dark ? !a.dark : a.file < b.file;

/** Applies the file name -> id rules above to a list of SVG paths of one provider. Sorted by id. */
export function assignIconIds(provider: CloudProvider, files: string[]): IconEntry[] {
  const byFull = new Map<string, Candidate>();
  for (const file of files) {
    const c = parsePath(file);
    if (!c) continue;
    const prev = byFull.get(c.full);
    if (!prev || better(c, prev)) byFull.set(c.full, c);
  }

  const byShort = new Map<string, Candidate[]>();
  for (const c of byFull.values()) {
    const s = shortName(provider, c.full);
    byShort.set(s, [...(byShort.get(s) ?? []), c]);
  }

  const out = new Map<string, IconEntry>();
  const ordered = [...byShort.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [short, group] of ordered) {
    for (const c of group) {
      const local = group.length === 1 ? short : c.full;
      const id = `${provider}.${out.has(`${provider}.${local}`) ? c.full : local}`;
      if (out.has(id)) continue;
      out.set(id, { id, provider, label: labelFor(c.name), file: c.file });
    }
  }
  return [...out.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

// ---------------------------------------------------------------------------

function listSvgs(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue; // markers and unfinished downloads
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listSvgs(root, p));
    else if (/\.svg$/i.test(e.name)) out.push(relative(root, p));
  }
  return out;
}

const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, " ")
    .trim();

/**
 * Builds the catalog from `<packDir>/<azure|aws|gcp>/**.svg` (the layout `ensureIconPacks` writes) plus
 * the built-in neutral shapes. `aliasesPath` is a JSON file `{ "<provider>": { "<human name>": "<id>" } }`;
 * aliases whose id is not in the installed packs are ignored.
 */
export function buildCatalog(packDir: string, aliasesPath: string): IconCatalog {
  const entries = new Map<string, IconEntry>();
  const builtinSvg = new Map<string, string>();
  for (const b of BUILTIN) {
    entries.set(b.id, { id: b.id, provider: b.provider, label: b.label, file: `builtin:${b.id}` });
    builtinSvg.set(b.id, b.svg);
  }
  for (const provider of CLOUDS) {
    const root = join(packDir, provider);
    if (!existsSync(root)) continue;
    for (const e of assignIconIds(provider, listSvgs(root))) entries.set(e.id, { ...e, file: join(root, e.file) });
  }

  const aliases = new Map<string, string>();
  const raw = JSON.parse(readFileSync(aliasesPath, "utf8")) as Record<string, Record<string, string>>;
  for (const map of Object.values(raw)) {
    for (const [name, id] of Object.entries(map)) if (entries.has(id)) aliases.set(normalise(name), id);
  }

  const svgCache = new Map<string, string>();
  return {
    resolve(idOrAlias) {
      const key = idOrAlias.trim();
      const id = entries.has(key) ? key : entries.has(key.toLowerCase()) ? key.toLowerCase() : aliases.get(normalise(key));
      return id === undefined ? undefined : entries.get(id);
    },
    has: (id) => entries.has(id),
    svg(id) {
      const entry = entries.get(id);
      if (!entry) throw new Error(`Unknown icon id: ${id}`);
      const builtin = builtinSvg.get(id);
      if (builtin) return builtin;
      let text = svgCache.get(id);
      if (text === undefined) {
        text = readFileSync(entry.file, "utf8");
        svgCache.set(id, text);
      }
      return text;
    },
    list: (provider) =>
      [...entries.values()].filter((e) => !provider || e.provider === provider).sort((a, b) => (a.id < b.id ? -1 : 1)),
  };
}
