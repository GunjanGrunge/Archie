#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCatalog, defaultAliasesPath, type IconCatalog } from "./icons/catalog.js";
import { defaultCacheDir, ensureIconPacks, IconSetupError, IconSourcesError, installedProviders, installPackFromZip, loadSources, type CloudName } from "./icons/fetch.js";
import { diffDiagrams } from "./diff.js";
import { duplicateNodeIconLabels } from "./duplicates.js";
import { folderSlug } from "./slug.js";
import { layoutDiagram } from "./layout.js";
import type { Diagram } from "./schema.js";
import { filterDiagramByView, isViewName, VIEWS, type ViewName } from "./view.js";
import { renderSvg } from "./svg.js";
import { missingPackHint, validateDiagram, type Issue } from "./validate.js";
import { toPng } from "./export/png.js";
import { toJpeg } from "./export/jpeg.js";
import { toHtml } from "./export/html.js";
import { toPptx, type PptxView } from "./export/pptx.js";

/** Exit codes: 0 success, 1 invalid diagram or unexpected error, 2 usage or unreadable input, 3 icon setup failed. */
const EXIT_INVALID = 1;
const EXIT_USAGE = 2;
const EXIT_ICONS = 3;

const FORMATS = ["png", "jpeg", "html", "pptx"] as const;
type Format = (typeof FORMATS)[number];

type Command = {
  summary: string;
  usage: string;
  run: (args: string[]) => Promise<number>;
};

class UsageError extends Error {
  /** `oneLine`: print only the message, without the usage line. */
  constructor(message: string, readonly oneLine = false) {
    super(message);
  }
}

/** Splits `args` into positionals and `--name value` / `--name=value` options (only the names in `known`). */
function parseArgs(
  args: string[],
  known: string[],
  flags: string[] = [],
): { positional: string[]; options: Map<string, string> } {
  const positional: string[] = [];
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (eq === -1 && flags.includes(name)) {
      options.set(name, "true"); // boolean flag: present or not
      continue;
    }
    if (!known.includes(name)) throw new UsageError(`unknown option --${name}`);
    const value = eq === -1 ? args[++i] : a.slice(eq + 1);
    if (value === undefined || value === "") throw new UsageError(`--${name} needs a value`);
    options.set(name, value);
  }
  return { positional, options };
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

/**
 * File name stem for a diagram title: lower case, every run of characters that are not letters or digits
 * (in any script, so CJK and accented titles stay readable) becomes `-`, trimmed, at most 80 characters;
 * `diagram` when nothing is left; a Windows reserved device name (con, prn, aux, nul, com1 to com9, lpt1 to lpt9) gets `-diagram` appended.
 */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  const cut = [...slug].slice(0, 80).join("").replace(/-+$/, "");
  if (!cut) return "diagram";
  return WINDOWS_RESERVED.test(cut) ? `${cut}-diagram` : cut;
}

/** Reads and parses a JSON file; problems become a one-line message (`what` names the file's role). */
function readJson(path: string, what = "diagram"): { value: unknown } | { error: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const why = code === "ENOENT" ? "file not found" : code === "EISDIR" ? "it is a folder" : (err as Error).message;
    return { error: `Cannot read ${what} file "${path}": ${why}` };
  }
  try {
    return { value: JSON.parse(text.replace(/^﻿/, "")) };
  } catch (err) {
    return { error: `Invalid JSON in "${path}": ${(err as Error).message.split("\n")[0]}` };
  }
}

const severity = (i: Issue) => (i.code === "unknown-icon" ? "warning" : "error");
const issueLine = (i: Issue) => `${severity(i)} ${i.code} ${i.ref ?? "-"} ${i.message}`;

/** Diagrams carry exact catalog ids: an alias or other spelling is not accepted, but is suggested. */
const strictIcons = (catalog: IconCatalog) =>
  [(id: string) => catalog.has(id), (text: string) => catalog.resolve(text)?.id] as const;

function hasInstalledPacks(catalog: IconCatalog): boolean {
  return (["azure", "aws", "gcp"] as const).some((p) => catalog.list(p).length > 0);
}

/** Cloud providers without any installed icon: their unknown icons get the "pack is not installed" hint. */
function missingPacks(catalog: IconCatalog): Set<string> {
  return new Set((["azure", "aws", "gcp"] as const).filter((p) => catalog.list(p).length === 0));
}

/** `--view net,sec` (also repeated): the views asked for in a fixed order; undefined for all (the whole diagram). */
function parseViews(raw: string[]): ViewName[] | undefined {
  if (raw.length === 0) return undefined;
  const asked = raw.flatMap((v) => v.split(",")).map((v) => v.trim().toLowerCase()).filter(Boolean);
  const unknown = asked.filter((v) => v !== "all" && !isViewName(v));
  if (unknown.length || asked.length === 0) {
    throw new UsageError(`unknown view ${unknown.map((v) => `"${v}"`).join(", ") || "(none given)"}; valid views are net, sec, app and all (e.g. --view net,sec)`, true);
  }
  if (asked.includes("all")) return undefined;
  return (Object.keys(VIEWS) as ViewName[]).filter((v) => asked.includes(v));
}

function parseFormats(raw: string | undefined): Format[] {
  if (raw === undefined) return [...FORMATS];
  const asked = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .map((s) => (s === "jpg" ? "jpeg" : s)) // common alias
    .filter(Boolean);
  const unknown = asked.filter((f) => !(FORMATS as readonly string[]).includes(f));
  if (unknown.length || asked.length === 0) {
    throw new UsageError(
      `unknown format${unknown.length === 1 ? "" : "s"} ${unknown.map((f) => `"${f}"`).join(", ") || "(none given)"}; ` +
        `valid formats are ${FORMATS.join(", ")} (jpg is accepted for jpeg; comma-separated, e.g. --formats png,pptx)`,
    );
  }
  return FORMATS.filter((f) => asked.includes(f));
}

// ---------------------------------------------------------------------------

/** The download sources for a cache folder; a bad override file is a usage problem (exit 2). */
function sourcesFor(cacheDir: string) {
  try {
    return loadSources(cacheDir);
  } catch (err) {
    if (err instanceof IconSourcesError) throw new UsageError(err.message, true);
    throw err;
  }
}

const CLOUDS: readonly CloudName[] = ["azure", "aws", "gcp"];

async function setupIcons(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["cache-dir", "from-zip"]);
  const cacheDir = resolve(options.get("cache-dir") ?? defaultCacheDir());
  const sources = sourcesFor(cacheDir);

  const fromZip = options.get("from-zip");
  if (fromZip !== undefined) {
    if (!(CLOUDS as readonly string[]).includes(fromZip)) {
      throw new UsageError(`--from-zip needs a provider (${CLOUDS.join(", ")}) followed by the zip file, e.g. setup-icons --from-zip aws icons.zip`, true);
    }
    if (positional.length !== 1) throw new UsageError(`--from-zip ${fromZip} needs exactly one zip file`, true);
    const provider = fromZip as CloudName;
    let zip: Uint8Array;
    try {
      zip = new Uint8Array(readFileSync(positional[0]));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      console.error(`Cannot read the zip file "${positional[0]}": ${code === "ENOENT" ? "file not found" : code === "EISDIR" ? "it is a folder" : (err as Error).message}`);
      return EXIT_USAGE;
    }
    try {
      const licenceUrl = sources.find((s) => s.provider === provider)?.licenceUrl ?? "";
      const installed = installPackFromZip({
        cacheDir,
        provider,
        zip,
        fileName: positional[0],
        licenceUrl,
        replaceOthers: sources.filter((s) => s.provider === provider).length === 1,
      });
      console.log(`Installed ${installed.icons} ${provider} SVG files from ${positional[0]} into ${cacheDir}`);
      console.log(`The ${provider} icons are now used as they are; the tool no longer downloads ${provider} packs (run setup-icons without --from-zip to download again).`);
    } catch (err) {
      console.error(`Cannot install "${positional[0]}" as the ${provider} icon pack: ${(err as Error).message}`);
      return EXIT_USAGE;
    }
    const catalog = buildCatalog(cacheDir, defaultAliasesPath());
    console.log(`  ${provider}: ${catalog.list(provider).length} icons`);
    if (licenceNotice(sources)) console.log(licenceNotice(sources));
    return 0;
  }

  if (positional.length) throw new UsageError(`unexpected argument ${positional[0]}`);
  console.log(`Installing official icon packs into ${cacheDir}`);
  try {
    await ensureIconPacks({ cacheDir, sources, replaceManual: true, onWarning: (message) => console.warn(message) });
  } catch (err) {
    if (err instanceof IconSetupError) {
      console.error(err.message);
      return EXIT_ICONS;
    }
    throw err;
  }
  const catalog = buildCatalog(cacheDir, defaultAliasesPath());
  for (const provider of CLOUDS) {
    console.log(`  ${provider}: ${catalog.list(provider).length} icons`);
  }
  console.log(licenceNotice(sources));
  return 0;
}

function licenceNotice(sources: { licenceUrl: string }[]): string {
  return ["Icons are used unmodified under each vendor's terms:", ...[...new Set(sources.map((s) => s.licenceUrl))].map((u) => `  ${u}`)].join("\n");
}

async function validate(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["cache-dir"]);
  if (positional.length !== 1) throw new UsageError("expected exactly one diagram file");
  const input = readJson(positional[0]);
  if ("error" in input) {
    console.error(input.error);
    return EXIT_USAGE;
  }
  // Validation never downloads: it checks icons against whatever packs are already installed.
  const cacheDir = resolve(options.get("cache-dir") ?? defaultCacheDir());
  const catalog = buildCatalog(cacheDir, defaultAliasesPath());
  const checkIcons = hasInstalledPacks(catalog);
  const result = validateDiagram(input.value, checkIcons ? strictIcons(catalog)[0] : () => true, strictIcons(catalog)[1], missingPacks(catalog));
  for (const issue of result.issues) console.log(issueLine(issue));
  if (!checkIcons) {
    console.warn(`Note: no icon packs are installed in "${cacheDir}", so icon IDs were not checked. Run \`archie setup-icons\` once.`);
  }
  const errors = result.issues.filter((i) => severity(i) === "error").length;
  const warnings = result.issues.length - errors;
  if (!result.ok) {
    console.log(`Invalid diagram: ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}.`);
    return EXIT_INVALID;
  }
  console.log(`Diagram is valid${warnings ? ` (${warnings} warning${warnings === 1 ? "" : "s"})` : ""}.`);
  return 0;
}

async function render(args: string[]): Promise<number> {
  // --view may be repeated and/or comma-separated: collect every occurrence before the generic option parsing.
  const viewValues: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--view") {
      const v = args[++i];
      if (v === undefined || v === "") throw new UsageError("--view needs a value");
      viewValues.push(v);
    } else if (args[i].startsWith("--view=")) {
      viewValues.push(args[i].slice("--view=".length));
    } else rest.push(args[i]);
  }
  const views = parseViews(viewValues);
  const { positional, options } = parseArgs(rest, ["formats", "out", "cache-dir"]);
  if (positional.length !== 1) throw new UsageError("expected exactly one diagram file");
  const outOption = options.get("out");
  if (outOption === undefined) throw new UsageError("--out <dir> is required");
  const formats = parseFormats(options.get("formats"));
  const outDir = resolve(outOption);
  // The folder, or the nearest part of its path that exists, must be a folder (not a file).
  for (let p = outDir; ; p = dirname(p)) {
    if (existsSync(p)) {
      if (!statSync(p).isDirectory()) {
        console.error(`--out "${outDir}": "${p}" is a file, not a folder: choose a folder for the output files.`);
        return EXIT_USAGE;
      }
      break;
    }
    if (dirname(p) === p) break;
  }

  const input = readJson(positional[0]);
  if ("error" in input) {
    console.error(input.error);
    return EXIT_USAGE;
  }

  const cacheDir = resolve(options.get("cache-dir") ?? defaultCacheDir());
  try {
    await ensureIconPacks({ cacheDir, sources: sourcesFor(cacheDir), skipRecentFailures: true, onWarning: (message) => console.warn(message) });
  } catch (err) {
    if (err instanceof IconSetupError) {
      console.error(err.message);
      return EXIT_ICONS;
    }
    throw err;
  }
  const catalog = buildCatalog(cacheDir, defaultAliasesPath());

  const result = validateDiagram(input.value, ...strictIcons(catalog), missingPacks(catalog));
  if (!result.ok || !result.diagram) {
    for (const issue of result.issues.filter((i) => severity(i) === "error")) console.error(issueLine(issue));
    console.error("Nothing was rendered: fix the errors above and run render again.");
    return EXIT_INVALID;
  }
  let d = result.diagram;
  let fileStem = slugify(d.title);
  if (views) {
    const filtered = filterDiagramByView(d, views);
    if (filtered.nodes.length === 0) {
      console.error(`no nodes with prefix ${views.map((v) => VIEWS[v].prefix).join(" or ")} in this diagram (ids not prefixed by the specialists?)`);
      return EXIT_INVALID;
    }
    fileStem = `${fileStem}-${views.join("-")}`;
    d = filtered;
  }

  const layout = await layoutDiagram(d);
  // Stand-alone images stay clean; HTML and the deck show number badges that match their component lists.
  const wantsPlain = formats.includes("png") || formats.includes("jpeg");
  const wantsNumbered = formats.includes("html") || formats.includes("pptx");
  const plain = wantsPlain ? renderSvg(d, layout, catalog) : undefined;
  const numbered = wantsNumbered ? renderSvg(d, layout, catalog, { showNumbers: true }) : undefined;
  const missing = (plain ?? numbered)!.missingIcons;
  const aliased = (plain ?? numbered)!.aliasedIcons;

  const files: [Format, Buffer | string][] = [];
  for (const f of formats) {
    if (f === "png") files.push([f, await toPng(plain!.svg)]);
    else if (f === "jpeg") files.push([f, await toJpeg(plain!.svg)]);
    else if (f === "html") files.push([f, toHtml(d, numbered!.svg, layout.numbering)]);
    else files.push([f, await toPptx(d, await toPng(numbered!.svg), layout.numbering, { views: await deckViews(d, catalog, views !== undefined) })]);
  }

  mkdirSync(outDir, { recursive: true });
  const stem = fileStem;
  console.log("Wrote:");
  for (const [ext, data] of files) {
    const path = join(outDir, `${stem}.${ext}`);
    writeFileSync(path, data);
    console.log(`  ${path}`);
  }
  if (aliased.length) console.warn(`Warning: icon aliases used (prefer exact ids): ${aliased.join(", ")}`);
  if (missing.length) {
    console.log(`Missing icons (drawn as a generic shape): ${missing.join(", ")}`);
    console.log("Use `archie validate` to see which nodes use them.");
  }
  return 0;
}

const PROVIDERS = ["azure", "aws", "gcp", "onprem", "generic"] as const;
type ProviderName = (typeof PROVIDERS)[number];

/** Makes sure the icon packs are installed (first run downloads them) and loads the catalog. */
/** Diagrams with more nodes than this get a slide per non-empty view in the deck. */
const VIEW_SLIDES_MIN_NODES = 30;
const VIEW_SLIDES_MIN_VIEW_NODES = 3;

/**
 * Extra deck pictures for a large diagram: one per view (net, sec, app) that has at least 3 nodes. None for a
 * small diagram, for a render that already is a single view, or when no node id carries the specialist prefixes.
 */
async function deckViews(d: Diagram, catalog: IconCatalog, isViewRender: boolean): Promise<PptxView[]> {
  if (isViewRender || d.nodes.length <= VIEW_SLIDES_MIN_NODES) return [];
  const out: PptxView[] = [];
  for (const v of Object.keys(VIEWS) as ViewName[]) {
    const part = filterDiagramByView(d, [v]);
    if (part.nodes.length < VIEW_SLIDES_MIN_VIEW_NODES) continue;
    const svg = renderSvg(part, await layoutDiagram(part), catalog).svg;
    out.push({ label: VIEWS[v].title, png: await toPng(svg) });
  }
  return out;
}

async function prepareCatalog(cacheDir: string): Promise<IconCatalog | number> {
  try {
    await ensureIconPacks({ cacheDir, sources: sourcesFor(cacheDir), skipRecentFailures: true, onWarning: (message) => console.warn(message) });
  } catch (err) {
    if (err instanceof IconSetupError) {
      console.error(err.message);
      return EXIT_ICONS;
    }
    throw err;
  }
  return buildCatalog(cacheDir, defaultAliasesPath());
}

/** Alias names per icon ID, from the aliases file shipped with the renderer. */
function aliasesById(catalog: IconCatalog): Map<string, string[]> {
  const raw = JSON.parse(readFileSync(defaultAliasesPath(), "utf8")) as Record<string, Record<string, string>>;
  const out = new Map<string, string[]>();
  for (const map of Object.values(raw)) {
    for (const [name, id] of Object.entries(map)) {
      if (!catalog.has(id)) continue;
      out.set(id, [...(out.get(id) ?? []), name]);
    }
  }
  return out;
}

async function listIcons(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["provider", "query", "limit", "cache-dir"], ["labels"]);
  // Extra words are taken as part of the query, so an unquoted `--query key vault` still works.
  const provider = options.get("provider");
  if (provider === undefined) throw new UsageError(`--provider <${PROVIDERS.join("|")}> is required`);
  if (!(PROVIDERS as readonly string[]).includes(provider)) {
    throw new UsageError(`unknown provider "${provider}"; valid providers are ${PROVIDERS.join(", ")}`, true);
  }
  const limitRaw = options.get("limit") ?? "200";
  const limit = Number(limitRaw);
  if (!/^\d+$/.test(limitRaw) || limit < 1) throw new UsageError(`--limit must be a positive whole number, got "${limitRaw}"`);

  const prepared = await prepareCatalog(resolve(options.get("cache-dir") ?? defaultCacheDir()));
  if (typeof prepared === "number") return prepared;
  const catalog = prepared;
  if ((CLOUDS as readonly string[]).includes(provider) && catalog.list(provider as ProviderName).length === 0) {
    console.error(`No ${provider} icons are available: the ${provider} icon pack is not installed. Run \`archie setup-icons\` (needs the internet), or install a downloaded zip with \`archie setup-icons --from-zip ${provider} <file.zip>\`; see the README, section "Icon packs".`);
    return EXIT_ICONS;
  }

  const tokens = [options.get("query") ?? "", ...positional].join(" ").toLowerCase().split(/\s+/).filter(Boolean);
  const aliases = tokens.length ? aliasesById(catalog) : new Map<string, string[]>();
  const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  /** 0 = the token is the whole ID (or its part after the provider), 1 = a word or word start in the ID, label or alias, 2 = any other substring, undefined = no match. */
  const tokenRank = (e: { id: string; label: string }, t: string): 0 | 1 | 2 | undefined => {
    const id = e.id.toLowerCase();
    if (id === t || id.slice(id.indexOf(".") + 1) === t) return 0;
    const names = [e.id, e.label, ...(aliases.get(e.id) ?? [])];
    if (names.some((n) => words(n).some((w) => w.startsWith(t)))) return 1;
    const hay = names.join(" ").toLowerCase();
    return hay.includes(t) ? 2 : undefined;
  };
  // Ranked by relevance (the worst-ranked word of the query decides), then by ID: the catalog list is already ID-sorted and the sort is stable.
  const ranked = catalog
    .list(provider as ProviderName)
    .map((e) => {
      const ranks = tokens.map((t) => tokenRank(e, t));
      return { e, rank: ranks.some((r) => r === undefined) ? undefined : Math.max(0, ...(ranks as number[])) };
    })
    .filter((x) => !tokens.length || x.rank !== undefined);
  if (tokens.length) ranked.sort((a, b) => (a.rank as number) - (b.rank as number));
  const matches = ranked.map((x) => x.e);
  if (matches.length === 0 && tokens.length) {
    console.warn(`no icons match "${tokens.join(" ")}" for ${provider}`);
    return 0;
  }
  const shown = matches.slice(0, limit);
  for (const e of shown) console.log(options.has("labels") ? `${e.id}\t${e.label}` : e.id);
  if (shown.length < matches.length) {
    console.warn(`Showing ${shown.length} of ${matches.length} matching icons; narrow the search with --query or raise --limit.`);
  }
  return 0;
}

// ---------------------------------------------------------------------------

const LIST_KEYS = ["assumptions", "risks", "openQuestions", "securityNotes", "costNotes"] as const;
const ITEM_KEYS = ["nodes", "groups", "edges"] as const;
const FRAGMENT_KEYS = [...ITEM_KEYS, ...LIST_KEYS] as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** JSON with sorted object keys, so equal content compares equal whatever the key order. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isObject(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * The lead escapes every `<` as `&lt;` when it pastes user text into agent messages (a transport safety for
 * the `<requirements>` delimiter), and the composer copies META as it received it. `merge` restores the `<`
 * in the strings META supplies, so the diagram carries what the user wrote. Only `&lt;` is decoded (never
 * `&amp;` or other entities): a literal `&lt;` the user really wants must be written `&amp;lt;` in META.
 * Fragment strings are never decoded.
 */
const META_TEXT_KEYS = ["title", "summary", "requirements", "useCases", ...LIST_KEYS] as const;
function decodeMetaTransport(meta: Record<string, unknown>): Record<string, unknown> {
  const dec = (v: unknown) => (typeof v === "string" ? v.replace(/&lt;/g, "<") : v);
  const out = { ...meta };
  for (const key of META_TEXT_KEYS) {
    const v = out[key];
    if (v === undefined) continue;
    out[key] = Array.isArray(v) ? v.map(dec) : dec(v);
  }
  return out;
}

interface Source {
  file: string;
  data: Record<string, unknown>;
}

async function merge(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["out", "meta", "cache-dir", "skeleton"]);
  const outOption = options.get("out");
  const metaOption = options.get("meta");
  if (outOption === undefined) throw new UsageError("--out <diagram.json> is required");
  if (metaOption === undefined) throw new UsageError("--meta <meta.json> is required");
  if (positional.length === 0) throw new UsageError("expected at least one fragment file");

  let skeleton: SkeletonInfo | undefined;
  if (options.has("skeleton")) {
    const sk = readSkeleton(options.get("skeleton")!);
    if ("error" in sk) {
      console.error(sk.error);
      return EXIT_USAGE;
    }
    skeleton = sk;
  }

  // The meta file comes first, so the arrays it carries lead the merged arrays.
  const sources: Source[] = [];
  const files: [string, string][] = [[metaOption, "meta"], ...positional.map((p): [string, string] => [p, "fragment"])];
  for (const [file, what] of files) {
    const input = readJson(file, what);
    if ("error" in input) {
      console.error(input.error);
      return EXIT_USAGE;
    }
    if (!isObject(input.value)) {
      console.error(`The ${what} file "${file}" must contain a JSON object.`);
      return EXIT_USAGE;
    }
    for (const key of what === "meta" ? ["requirements", "useCases", ...FRAGMENT_KEYS] : FRAGMENT_KEYS) {
      const v = input.value[key];
      if (v !== undefined && !Array.isArray(v)) {
        console.error(`The ${what} file "${file}": "${key}" must be an array.`);
        return EXIT_USAGE;
      }
    }
    if (what === "fragment") {
      for (const key of Object.keys(input.value)) {
        if (!(FRAGMENT_KEYS as readonly string[]).includes(key)) console.warn(`warning unknown-key ${file} ${key}: ignored (not a fragment key)`);
      }
    }
    sources.push({ file, data: what === "meta" ? decodeMetaTransport(input.value) : input.value });
  }
  const meta = sources[0].data;

  const conflicts: string[] = [];
  const merged: Record<string, unknown[]> = {};

  // nodes and edges: identical duplicates collapse, differing ones conflict
  for (const kind of ["nodes", "edges"] as const) {
    const seen = new Map<string, { item: unknown; file: string }>();
    const items: unknown[] = [];
    for (const { file, data } of sources) {
      for (const item of (data[kind] as unknown[] | undefined) ?? []) {
        const id = isObject(item) && typeof item.id === "string" ? item.id : undefined;
        if (id === undefined) {
          items.push(item); // malformed: the schema check below reports it
          continue;
        }
        const prev = seen.get(id);
        if (!prev) {
          seen.set(id, { item, file });
          items.push(item);
        } else if (stable(prev.item) !== stable(item)) {
          conflicts.push(`conflict ${kind === "nodes" ? "node" : "edge"} ${id} ${prev.file} ${file}`);
        }
      }
    }
    merged[kind] = items;
  }

  // groups: the same id merges children and needs the same label, provider and kind
  {
    const seen = new Map<string, { group: Record<string, unknown>; file: string }>();
    const items: unknown[] = [];
    for (const { file, data } of sources) {
      for (const item of (data.groups as unknown[] | undefined) ?? []) {
        const id = isObject(item) && typeof item.id === "string" ? item.id : undefined;
        if (id === undefined || !isObject(item)) {
          items.push(item);
          continue;
        }
        const prev = seen.get(id);
        if (!prev) {
          const copy = { ...item, children: Array.isArray(item.children) ? [...new Set(item.children as unknown[])] : item.children };
          seen.set(id, { group: copy, file });
          items.push(copy);
          continue;
        }
        const differs = (["label", "provider", "kind"] as const).filter((k) => prev.group[k] !== item[k]);
        if (differs.length) {
          conflicts.push(`conflict group ${id} ${prev.file} ${file} (${differs.join(", ")} differ)`);
          continue;
        }
        const children = prev.group.children;
        if (Array.isArray(children) && Array.isArray(item.children)) {
          for (const c of item.children) if (!children.includes(c)) children.push(c);
        }
        if (prev.group.note === undefined && item.note !== undefined) prev.group.note = item.note;
      }
    }
    merged.groups = items;
  }

  if (conflicts.length) {
    for (const line of conflicts) console.log(line);
    console.log(`Not merged: ${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"}. Nothing was written.`);
    return EXIT_INVALID;
  }

  // text lists: whitespace-normalised, de-duplicated case-insensitively, order preserved
  const lists: Record<string, unknown[]> = {};
  for (const key of LIST_KEYS) {
    const seen = new Set<string>();
    lists[key] = [];
    for (const { data } of sources) {
      for (const raw of (data[key] as unknown[] | undefined) ?? []) {
        if (typeof raw !== "string") {
          lists[key].push(raw); // the schema check below reports it
          continue;
        }
        const text = raw.replace(/\s+/g, " ").trim();
        if (!text || seen.has(text.toLowerCase())) continue;
        seen.add(text.toLowerCase());
        lists[key].push(text);
      }
    }
  }

  const diagram = {
    schemaVersion: 1,
    title: meta.title,
    summary: meta.summary,
    requirements: meta.requirements ?? [],
    useCases: meta.useCases ?? [],
    nodes: merged.nodes,
    groups: merged.groups,
    edges: merged.edges,
    ...lists,
  };

  const prepared = await prepareCatalog(resolve(options.get("cache-dir") ?? defaultCacheDir()));
  if (typeof prepared === "number") return prepared;
  const catalog = prepared;
  const result = validateDiagram(diagram, ...strictIcons(catalog), missingPacks(catalog));
  for (const issue of result.issues) console.log(issueLine(issue));
  const errors = result.issues.filter((i) => severity(i) === "error").length;
  const warnings = result.issues.length - errors;
  if (!result.ok) {
    console.log(`Not merged: ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}. Nothing was written.`);
    return EXIT_INVALID;
  }

  if (skeleton) {
    const skErrors = checkSkeleton(skeleton, result.diagram!);
    if (skErrors.length) {
      for (const line of skErrors) console.log(line);
      console.log(`Not merged: ${skErrors.length} skeleton error${skErrors.length === 1 ? "" : "s"}. Nothing was written.`);
      return EXIT_INVALID;
    }
  }

  const byEnds = new Map<string, string[]>();
  for (const e of result.diagram!.edges) {
    const key = `${e.from} -> ${e.to}`;
    byEnds.set(key, [...(byEnds.get(key) ?? []), e.id]);
  }
  for (const [ends, ids] of byEnds) if (ids.length > 1) console.warn(`warning duplicate-edge-endpoints ${ends}: ${ids.join(", ")}`);
  for (const w of duplicateNodeIconLabels(result.diagram!.nodes)) console.warn(w);

  const out = resolve(outOption);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, JSON.stringify(diagram, null, 2) + "\n");
    renameSync(tmp, out);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  const d = result.diagram!;
  console.log(
    `Wrote ${out}: ${d.nodes.length} nodes, ${d.groups.length} groups, ${d.edges.length} edges` +
      `${warnings ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}.`,
  );
  return 0;
}

// ---------------------------------------------------------------------------

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;

interface SkeletonInfo {
  groups: Map<string, Record<string, unknown>>;
  knownNodes: Set<string>;
  /** Optional `group` hint per known node (a skeleton group id). */
  hints: Map<string, string>;
}

/** Reads a skeleton file: `{ "groups": [{id,label,provider,kind,children}], "knownNodes"?: [{id,label?,group?}|string] }`. */
function readSkeleton(path: string): SkeletonInfo | { error: string } {
  const input = readJson(path, "skeleton");
  if ("error" in input) return input;
  const v = input.value;
  if (!isObject(v) || !Array.isArray(v.groups)) return { error: `The skeleton file "${path}" must be an object with a "groups" array.` };
  const groups = new Map<string, Record<string, unknown>>();
  for (const g of v.groups) if (isObject(g) && typeof g.id === "string") groups.set(g.id, g);
  const known = new Set<string>();
  const hints = new Map<string, string>();
  if (v.knownNodes !== undefined) {
    if (!Array.isArray(v.knownNodes)) return { error: `The skeleton file "${path}": "knownNodes" must be an array.` };
    for (const k of v.knownNodes) {
      const id = typeof k === "string" ? k : isObject(k) && typeof k.id === "string" ? k.id : undefined;
      if (id) known.add(id);
      if (id && isObject(k) && k.group !== undefined) {
        if (typeof k.group !== "string" || !groups.has(k.group)) {
          return { error: `The skeleton file "${path}": known node "${id}" has group ${JSON.stringify(k.group)}, which is not the id of a skeleton group.` };
        }
        hints.set(id, k.group);
      }
    }
  }
  return { groups, knownNodes: known, hints };
}

/** Every skeleton group, its nesting of other skeleton groups, and every known node must be in the merged diagram. */
function checkSkeleton(skeleton: SkeletonInfo, d: { nodes: { id: string }[]; groups: { id: string; children: string[] }[] }): string[] {
  const out: string[] = [];
  const groups = new Map(d.groups.map((g) => [g.id, g]));
  const nodeIds = new Set(d.nodes.map((n) => n.id));
  for (const [id, sg] of skeleton.groups) {
    const g = groups.get(id);
    if (!g) {
      out.push(`error skeleton-group-missing ${id} the skeleton group is not in the merged diagram (owner: network-topology)`);
      continue;
    }
    const children = Array.isArray(sg.children) ? sg.children : [];
    for (const c of children) {
      if (typeof c === "string" && skeleton.groups.has(c) && !g.children.includes(c)) {
        out.push(`error skeleton-nesting-missing ${id} -> ${c} the skeleton nests ${c} inside ${id} (owner: network-topology)`);
      }
    }
  }
  for (const id of skeleton.knownNodes) {
    if (!nodeIds.has(id)) out.push(`error skeleton-node-missing ${id} the skeleton promises this node (owner: the agent whose prefix it carries)`);
  }
  return out;
}

const FRAGMENT_NODE_BUDGET = 18;

async function checkFragment(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["skeleton", "cache-dir", "prefix"]);
  if (positional.length !== 1) throw new UsageError("expected exactly one fragment file");
  const prefix = options.get("prefix");
  if (prefix !== undefined && !/^[a-z0-9]+-$/.test(prefix)) throw new UsageError(`--prefix must be a lowercase id prefix ending in "-", such as net-, sec- or app-`, true);
  const input = readJson(positional[0], "fragment");
  if ("error" in input) {
    console.error(input.error);
    return EXIT_USAGE;
  }
  if (!isObject(input.value)) {
    console.error(`The fragment file "${positional[0]}" must contain a JSON object.`);
    return EXIT_USAGE;
  }
  const frag = input.value;
  let skeleton: SkeletonInfo | undefined;
  if (options.has("skeleton")) {
    const sk = readSkeleton(options.get("skeleton")!);
    if ("error" in sk) {
      console.error(sk.error);
      return EXIT_USAGE;
    }
    skeleton = sk;
  }
  const prepared = await prepareCatalog(resolve(options.get("cache-dir") ?? defaultCacheDir()));
  if (typeof prepared === "number") return prepared;
  const catalog = prepared;

  const issues: { severity: "error" | "warning"; code: string; ref: string; message: string }[] = [];
  const add = (severity: "error" | "warning", code: string, ref: string, message: string) => issues.push({ severity, code, ref, message });

  for (const key of Object.keys(frag)) {
    if (!(FRAGMENT_KEYS as readonly string[]).includes(key)) {
      add("error", "unknown-key", key, `Unknown key "${key}"; the fragment has exactly these keys: ${FRAGMENT_KEYS.join(", ")} (a misspelt key would be ignored by the merge)`);
    }
  }
  for (const key of FRAGMENT_KEYS) {
    if (!(key in frag)) add("error", "missing-key", key, `Missing key "${key}"; use [] when there is nothing`);
    else if (!Array.isArray(frag[key])) add("error", "not-array", key, `"${key}" must be an array`);
  }
  const arr = (k: string): unknown[] => (Array.isArray(frag[k]) ? (frag[k] as unknown[]) : []);

  const str = (v: unknown) => typeof v === "string";
  const nodes = arr("nodes").filter(isObject);
  const groups = arr("groups").filter(isObject);
  const edges = arr("edges").filter(isObject);
  for (const [kind, list] of [["nodes", arr("nodes")], ["groups", arr("groups")], ["edges", arr("edges")]] as const) {
    list.forEach((item, i) => {
      if (!isObject(item)) add("error", "schema", `${kind}[${i}]`, `${kind}[${i}] must be an object`);
    });
  }
  for (const n of nodes) {
    for (const k of ["id", "label", "icon"]) if (!str(n[k]) || n[k] === "") add("error", "schema", String(n.id ?? "-"), `Node "${String(n.id ?? "?")}" needs a non-empty string "${k}"`);
  }
  for (const g of groups) {
    for (const k of ["id", "label", "kind"]) if (!str(g[k])) add("error", "schema", String(g.id ?? "-"), `Group "${String(g.id ?? "?")}" needs a string "${k}"`);
    if (!["azure", "aws", "gcp", "onprem", "generic"].includes(String(g.provider))) {
      add("error", "schema", String(g.id ?? "-"), `Group "${String(g.id ?? "?")}" has provider "${String(g.provider)}"; use azure, aws, gcp, onprem or generic`);
    }
    if (!Array.isArray(g.children) || !g.children.every(str)) add("error", "schema", String(g.id ?? "-"), `Group "${String(g.id ?? "?")}" needs "children" as an array of ids`);
  }
  for (const key of LIST_KEYS) {
    arr(key).forEach((v, i) => {
      if (typeof v !== "string") add("error", "bad-text-entry", `${key}[${i}]`, `${key}[${i}] must be a plain sentence (a string), not ${Array.isArray(v) ? "an array" : typeof v}`);
    });
  }
  for (const e of edges) {
    for (const k of ["id", "from", "to"]) if (!str(e[k]) || e[k] === "") add("error", "schema", String(e.id ?? "-"), `Edge "${String(e.id ?? "?")}" needs a non-empty string "${k}"`);
    if (str(e.from) && e.from !== "" && e.from === e.to) add("error", "self-loop", String(e.id ?? "-"), `Edge "${String(e.id ?? "?")}" connects "${e.from}" to itself`);
    if (!str(e.label) || e.label.trim() === "") add("error", "missing-edge-label", String(e.id ?? "-"), `Edge "${String(e.id ?? "?")}" needs a label with the protocol or purpose`);
    if (e.style !== undefined && e.style !== "dashed" && e.style !== "solid") add("error", "schema", String(e.id ?? "-"), `Edge "${String(e.id ?? "?")}" has style "${String(e.style)}"; use "dashed" or leave it out`);
  }

  // ids: unique within the fragment (a skeleton group id repeated in one fragment is still one id), kebab-case
  const seen = new Set<string>();
  for (const item of [...nodes, ...groups, ...edges]) {
    const id = item.id;
    if (!str(id) || id === "") continue;
    if (seen.has(id)) add("error", "duplicate-id", id, `Duplicate id "${id}" in this fragment`);
    seen.add(id);
    if (!KEBAB.test(id)) add("error", "bad-id", id, `Id "${id}" must be lowercase kebab-case (a-z, 0-9, single dashes)`);
  }

  // nodes: catalog icon (an error here, unlike merge) and a note
  for (const n of nodes) {
    if (str(n.icon) && n.icon !== "" && !catalog.has(n.icon)) {
      add("error", "unknown-icon", String(n.id), `Node "${String(n.id)}" uses icon "${n.icon}", which is not in the catalog; find a real ID with list-icons or use a neutral generic/onprem shape and add a "no official icon: ..." assumption` + (missingPacks(catalog).has(n.icon.split(".")[0]) ? ` (${missingPackHint(n.icon.split(".")[0])})` : ""));
    }
    if (!str(n.note) || n.note.trim() === "") add("error", "missing-note", String(n.id), `Node "${String(n.id)}" needs a one-sentence note`);
  }

  // references
  const nodeIds = new Set(nodes.map((n) => n.id).filter(str));
  const groupIds = new Set(groups.map((g) => g.id).filter(str));
  for (const e of edges) {
    for (const end of [e.from, e.to]) {
      if (str(end) && end !== "" && !nodeIds.has(end) && !skeleton?.knownNodes.has(end)) {
        add("error", "dangling-edge", end, `Edge "${String(e.id)}" ends at "${end}", which is neither a node of this fragment${skeleton ? " nor a known node in the skeleton" : ""}`);
      }
    }
  }
  for (const g of groups) {
    if (!Array.isArray(g.children)) continue;
    for (const c of g.children) {
      if (str(c) && !nodeIds.has(c) && !groupIds.has(c) && !skeleton?.groups.has(c)) {
        add("error", "unknown-child", c, `Group "${String(g.id)}" lists child "${c}", which is not defined in this fragment${skeleton ? " or the skeleton" : ""}`);
      }
    }
  }
  if (skeleton) {
    for (const g of groups) {
      const sg = str(g.id) ? skeleton.groups.get(g.id) : undefined;
      if (sg) {
        for (const k of ["label", "provider", "kind"]) {
          if (sg[k] !== g[k]) add("error", "skeleton-mismatch", String(g.id), `Group "${String(g.id)}" must copy the skeleton exactly: ${k} is "${String(g[k])}" but the skeleton has "${String(sg[k])}"`);
        }
      } else if (str(g.id)) {
        add(
          prefix !== undefined && prefix !== "net-" ? "error" : "warning",
          "new-group",
          g.id,
          `Group "${g.id}" is not in the skeleton; new groups are allowed only for network-topology (subnets and similar details below skeleton level)`,
        );
      }
    }
  }
  if (prefix !== undefined) {
    for (const [k, hint] of skeleton?.hints ?? []) {
      if (!k.startsWith(prefix) || !nodeIds.has(k)) continue;
      // the node may sit in the hinted group itself or in a group of the fragment nested below it (for example a subnet)
      const below = new Set<string>();
      const stack = [hint];
      let found = false;
      while (stack.length && !found) {
        const gid = stack.pop()!;
        if (below.has(gid)) continue;
        below.add(gid);
        const host = groups.find((g) => g.id === gid);
        if (!host || !Array.isArray(host.children)) continue;
        if (host.children.includes(k)) found = true;
        else for (const c of host.children) if (str(c) && groupIds.has(c)) stack.push(c);
      }
      if (!found) {
        add("warning", "known-node-group-mismatch", k, `The skeleton places "${k}" in group "${hint}", but your fragment does not list it as a child of that group (copy the group and add the node to its children)`);
      }
    }
    for (const k of skeleton?.knownNodes ?? []) {
      if (k.startsWith(prefix) && !nodeIds.has(k)) {
        add("error", "missing-known-node", k, `The skeleton promises node "${k}" (your prefix ${prefix}); create it with exactly this id, or with a note and an openQuestions entry if you cannot serve it`);
      }
    }
    const own = (id: string) => id.startsWith(prefix) || skeleton?.groups.has(id) === true;
    for (const item of [...nodes, ...edges, ...groups]) {
      const id = item.id;
      if (!str(id) || id === "") continue;
      const isGroup = groups.includes(item);
      if (isGroup && !skeleton) continue; // without a skeleton, shared groups cannot be told apart
      if (!own(id)) add("error", "foreign-prefix", id, `Id "${id}" does not start with your prefix ${prefix} and is not a skeleton group`);
    }
  }

  if (nodes.length > FRAGMENT_NODE_BUDGET) {
    add("warning", "node-budget", String(nodes.length), `The fragment has ${nodes.length} nodes (soft budget ${FRAGMENT_NODE_BUDGET}); expected only when a fix needed more, and then the new total belongs in the summary and in assumptions`);
  }
  for (const i of issues) console.log(`${i.severity} ${i.code} ${i.ref} ${i.message}`);
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.length - errors;
  if (errors) {
    console.log(`Fragment has problems: ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}. Fix every error and run check-fragment again.`);
    return EXIT_INVALID;
  }
  console.log(`Fragment is valid${warnings ? ` (${warnings} warning${warnings === 1 ? "" : "s"})` : ""}.`);
  return 0;
}

async function diff(args: string[]): Promise<number> {
  const { positional } = parseArgs(args, []);
  if (positional.length !== 2) throw new UsageError("expected exactly two diagram files");
  const a = readJson(positional[0]);
  const b = readJson(positional[1]);
  for (const r of [a, b]) {
    if ("error" in r) {
      console.error(r.error);
      return EXIT_USAGE;
    }
  }
  const lines = diffDiagrams((a as { value: unknown }).value, (b as { value: unknown }).value);
  if (lines.length === 0) console.log("No differences.");
  for (const l of lines) console.log(l);
  return 0;
}

/** Longest title read from a `slug --file` file (bytes). */
const SLUG_FILE_MAX_BYTES = 1024;

async function slugCommand(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["file"]);
  const file = options.get("file");
  if (file !== undefined) {
    if (positional.length) throw new UsageError("give either --file <path> or a title, not both", true);
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      console.error(`Cannot read the title file "${file}": ${code === "ENOENT" ? "file not found" : code === "EISDIR" ? "it is a folder" : (err as Error).message}`);
      return EXIT_USAGE;
    }
    // First line only, UTF-8 with or without a BOM, at most 1 KB (a cut inside a character is harmless: the slug is ASCII).
    const text = new TextDecoder("utf-8").decode(bytes.subarray(0, SLUG_FILE_MAX_BYTES)).replace(/^\uFEFF/, "");
    console.log(folderSlug(text.split(/\r?\n/)[0]));
    return 0;
  }
  if (positional.length !== 1) throw new UsageError('expected exactly one argument: quote the title, e.g. slug "Contoso landing zone", or read it from a file with slug --file <path>', true);
  console.log(folderSlug(positional[0]));
  return 0;
}

async function inspect(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["max-edges"]);
  if (positional.length !== 1) throw new UsageError("expected exactly one diagram file");
  let maxEdges = 200;
  if (options.has("max-edges")) {
    const raw = options.get("max-edges")!;
    if (!/^\d+$/.test(raw)) throw new UsageError(`--max-edges must be a whole number, not "${raw}"`, true);
    maxEdges = Number(raw);
  }
  const input = readJson(positional[0]);
  if ("error" in input) {
    console.error(input.error);
    return EXIT_USAGE;
  }
  if (!isObject(input.value)) {
    console.error(`The diagram file "${positional[0]}" must contain a JSON object.`);
    return EXIT_USAGE;
  }
  const d = input.value;
  const list = (k: string): Record<string, unknown>[] => (Array.isArray(d[k]) ? (d[k] as unknown[]).filter(isObject) : []);
  const text = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
  const nodes = list("nodes");
  const groups = list("groups");
  const edges = list("edges");
  const nodeById = new Map(nodes.map((n) => [text(n.id), n]));
  const groupById = new Map(groups.map((g) => [text(g.id), g]));
  const childrenOf = (g: Record<string, unknown>): string[] => (Array.isArray(g.children) ? g.children.filter((c): c is string => typeof c === "string") : []);
  const nested = new Set(groups.flatMap(childrenOf));
  const nodeLine = (n: Record<string, unknown>) => `${text(n.id)}: ${text(n.label)} [${text(n.icon)}]`;

  const lines: string[] = [text(d.title, "(no title)"), `${nodes.length} nodes, ${groups.length} groups, ${edges.length} edges`, "", "Groups:"];
  const seen = new Set<string>();
  const walk = (g: Record<string, unknown>, depth: number) => {
    const pad = "  ".repeat(depth);
    lines.push(`${pad}${text(g.kind)} ${text(g.id)} "${text(g.label)}" (${text(g.provider)})`);
    seen.add(text(g.id));
    for (const c of childrenOf(g)) {
      const child = groupById.get(c);
      if (child && !seen.has(c)) walk(child, depth + 1);
      else if (nodeById.has(c)) lines.push(`${pad}  ${nodeLine(nodeById.get(c)!)}`);
    }
  };
  for (const g of groups) if (!nested.has(text(g.id))) walk(g, 0);
  for (const g of groups) if (!seen.has(text(g.id))) walk(g, 0); // groups in a cycle
  if (!groups.length) lines.push("  (none)");

  const placed = new Set(groups.flatMap(childrenOf));
  const loose = nodes.filter((n) => !placed.has(text(n.id)));
  lines.push("", "Ungrouped nodes:");
  if (loose.length) for (const n of loose) lines.push(`  ${nodeLine(n)}`);
  else lines.push("  (none)");

  lines.push("", "Edges:");
  for (const e of edges.slice(0, maxEdges)) lines.push(`  ${text(e.from)} -> ${text(e.to)} : ${text(e.label)} [${e.style === "dashed" ? "dashed" : "solid"}]`);
  if (edges.length > maxEdges) lines.push(`  ... ${edges.length - maxEdges} more`);
  if (!edges.length) lines.push("  (none)");

  for (const key of LIST_KEYS) {
    const items = Array.isArray(d[key]) ? (d[key] as unknown[]) : [];
    lines.push("", `${key}: ${items.length}`);
    for (const t of items.slice(0, 3)) lines.push(`  - ${typeof t === "string" ? t : JSON.stringify(t)}`);
  }
  console.log(lines.join("\n"));
  return 0;
}

const commands: Record<string, Command> = {
  inspect: {
    summary: "Print a compact text summary of a diagram file (groups, nodes, edges, notes) without reading all of it",
    usage: "inspect <diagram.json> [--max-edges <n>]",
    run: inspect,
  },
  slug: {
    summary: "Print the ASCII folder slug for a diagram title (used for diagrams/<slug>/)",
    usage: "slug --file <title.txt> | slug <title>",
    run: slugCommand,
  },
  diff: {
    summary: "List the differences between two diagram JSON files (added, removed, changed)",
    usage: "diff <a.json> <b.json>",
    run: diff,
  },
  render: {
    summary: "Render a diagram JSON file to png, jpeg, html or pptx",
    usage: "render <diagram.json> --out <dir> [--formats png,jpeg,html,pptx] [--view net|sec|app|all[,...]] [--cache-dir <dir>]",
    run: render,
  },
  validate: {
    summary: "Validate a diagram JSON file against the schema",
    usage: "validate <diagram.json> [--cache-dir <dir>]",
    run: validate,
  },
  "list-icons": {
    summary: "List catalog icon IDs of one provider (ranked by relevance, then ID), optionally filtered",
    usage: "list-icons --provider <azure|aws|gcp|onprem|generic> [--query <text>] [--limit <n>] [--labels] [--cache-dir <dir>]",
    run: listIcons,
  },
  merge: {
    summary: "Merge specialist fragments into one validated diagram file",
    usage: "merge --out <diagram.json> --meta <meta.json> [--skeleton <skeleton.json>] <fragment.json>... [--cache-dir <dir>]",
    run: merge,
  },
  "check-fragment": {
    summary: "Check one specialist fragment (shape, ids, icons, references) before merging",
    usage: "check-fragment <fragment.json> [--skeleton <skeleton.json>] [--prefix <net-|sec-|app->] [--cache-dir <dir>]",
    run: checkFragment,
  },
  "setup-icons": {
    summary: "Download and prepare cloud provider icon packs (or install a downloaded zip)",
    usage: "setup-icons [--cache-dir <dir>] | setup-icons --from-zip <azure|aws|gcp> <file.zip> [--cache-dir <dir>]",
    run: setupIcons,
  },
};

function helpText(): string {
  const lines = ["Usage: archie <command> [options]", "", "Commands:"];
  const width = Math.max(...Object.keys(commands).map((n) => n.length)) + 2;
  for (const [name, c] of Object.entries(commands)) {
    lines.push(`  ${name.padEnd(width)}${c.summary}`, `  ${"".padEnd(width)}  ${c.usage}`);
  }
  lines.push("", "Options:", "  --help      Show this help");
  return lines.join("\n");
}

export async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === "--help" || name === "-h") {
    console.log(helpText());
    return 0;
  }
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) {
    console.error(`Unknown command: ${name}\n`);
    console.error(helpText());
    return EXIT_USAGE;
  }
  try {
    return await command.run(rest);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(err.oneLine ? `${name}: ${err.message}` : `${name}: ${err.message}\nUsage: archie ${command.usage}`);
    return EXIT_USAGE;
  }
}

/**
 * Runs `mainFn` and turns an unexpected error into a one-line message and exit code 1
 * (the stack is printed only when ARCHIE_DEBUG is set).
 */
export async function runCli(argv: string[], mainFn: (argv: string[]) => Promise<number> = main): Promise<number> {
  try {
    return await mainFn(argv);
  } catch (err) {
    const debug = Boolean(process.env.ARCHIE_DEBUG);
    // A stack already starts with "Error: <message>".
    if (debug && err instanceof Error && err.stack) console.error(err.stack);
    else console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
