#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCatalog, defaultAliasesPath, type IconCatalog } from "./icons/catalog.js";
import { defaultCacheDir, ensureIconPacks, IconSetupError, loadSources } from "./icons/fetch.js";
import { layoutDiagram } from "./layout.js";
import { renderSvg } from "./svg.js";
import { validateDiagram, type Issue } from "./validate.js";
import { toPng } from "./export/png.js";
import { toJpeg } from "./export/jpeg.js";
import { toHtml } from "./export/html.js";
import { toPptx } from "./export/pptx.js";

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

class UsageError extends Error {}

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

/**
 * File name stem for a diagram title: lower case, every run of characters that are not letters or digits
 * (in any script, so CJK and accented titles stay readable) becomes `-`, trimmed, at most 80 characters;
 * `diagram` when nothing is left.
 */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  const cut = [...slug].slice(0, 80).join("").replace(/-+$/, "");
  return cut || "diagram";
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

function hasInstalledPacks(catalog: IconCatalog): boolean {
  return (["azure", "aws", "gcp"] as const).some((p) => catalog.list(p).length > 0);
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

async function setupIcons(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["cache-dir"]);
  if (positional.length) throw new UsageError(`unexpected argument ${positional[0]}`);
  const cacheDir = resolve(options.get("cache-dir") ?? defaultCacheDir());
  const sources = loadSources();
  console.log(`Installing official icon packs into ${cacheDir}`);
  try {
    await ensureIconPacks({ cacheDir, sources, onWarning: (message) => console.warn(message) });
  } catch (err) {
    if (err instanceof IconSetupError) {
      console.error(err.message);
      return EXIT_ICONS;
    }
    throw err;
  }
  const catalog = buildCatalog(cacheDir, defaultAliasesPath());
  for (const provider of ["azure", "aws", "gcp"] as const) {
    console.log(`  ${provider}: ${catalog.list(provider).length} icons`);
  }
  console.log("Icons are used unmodified under each vendor's terms:");
  for (const url of [...new Set(sources.map((s) => s.licenceUrl))]) console.log(`  ${url}`);
  return 0;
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
  const result = validateDiagram(input.value, checkIcons ? (id) => catalog.resolve(id) !== undefined : () => true);
  for (const issue of result.issues) console.log(issueLine(issue));
  if (!checkIcons) {
    console.warn(`Note: no icon packs are installed in "${cacheDir}", so icon IDs were not checked. Run \`cloud-architect setup-icons\` once.`);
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
  const { positional, options } = parseArgs(args, ["formats", "out", "cache-dir"]);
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
    await ensureIconPacks({ cacheDir, sources: loadSources(), onWarning: (message) => console.warn(message) });
  } catch (err) {
    if (err instanceof IconSetupError) {
      console.error(err.message);
      return EXIT_ICONS;
    }
    throw err;
  }
  const catalog = buildCatalog(cacheDir, defaultAliasesPath());

  const result = validateDiagram(input.value, (id) => catalog.resolve(id) !== undefined);
  if (!result.ok || !result.diagram) {
    for (const issue of result.issues.filter((i) => severity(i) === "error")) console.error(issueLine(issue));
    console.error("Nothing was rendered: fix the errors above and run render again.");
    return EXIT_INVALID;
  }
  const d = result.diagram;

  const layout = await layoutDiagram(d);
  // Stand-alone images stay clean; HTML and the deck show number badges that match their component lists.
  const wantsPlain = formats.includes("png") || formats.includes("jpeg");
  const wantsNumbered = formats.includes("html") || formats.includes("pptx");
  const plain = wantsPlain ? renderSvg(d, layout, catalog) : undefined;
  const numbered = wantsNumbered ? renderSvg(d, layout, catalog, { showNumbers: true }) : undefined;
  const missing = (plain ?? numbered)!.missingIcons;

  const files: [Format, Buffer | string][] = [];
  for (const f of formats) {
    if (f === "png") files.push([f, await toPng(plain!.svg)]);
    else if (f === "jpeg") files.push([f, await toJpeg(plain!.svg)]);
    else if (f === "html") files.push([f, toHtml(d, numbered!.svg, layout.numbering)]);
    else files.push([f, await toPptx(d, await toPng(numbered!.svg), layout.numbering)]);
  }

  mkdirSync(outDir, { recursive: true });
  const stem = slugify(d.title);
  console.log("Wrote:");
  for (const [ext, data] of files) {
    const path = join(outDir, `${stem}.${ext}`);
    writeFileSync(path, data);
    console.log(`  ${path}`);
  }
  if (missing.length) {
    console.log(`Missing icons (drawn as a generic shape): ${missing.join(", ")}`);
    console.log("Use `cloud-architect validate` to see which nodes use them.");
  }
  return 0;
}

const PROVIDERS = ["azure", "aws", "gcp", "onprem", "generic"] as const;
type ProviderName = (typeof PROVIDERS)[number];

/** Makes sure the icon packs are installed (first run downloads them) and loads the catalog. */
async function prepareCatalog(cacheDir: string): Promise<IconCatalog | number> {
  try {
    await ensureIconPacks({ cacheDir, sources: loadSources(), onWarning: (message) => console.warn(message) });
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
    throw new UsageError(`unknown provider "${provider}"; valid providers are ${PROVIDERS.join(", ")}`);
  }
  const limitRaw = options.get("limit") ?? "200";
  const limit = Number(limitRaw);
  if (!/^\d+$/.test(limitRaw) || limit < 1) throw new UsageError(`--limit must be a positive whole number, got "${limitRaw}"`);

  const prepared = await prepareCatalog(resolve(options.get("cache-dir") ?? defaultCacheDir()));
  if (typeof prepared === "number") return prepared;
  const catalog = prepared;

  const tokens = [options.get("query") ?? "", ...positional].join(" ").toLowerCase().split(/\s+/).filter(Boolean);
  const aliases = tokens.length ? aliasesById(catalog) : new Map<string, string[]>();
  const matches = catalog.list(provider as ProviderName).filter((e) => {
    if (!tokens.length) return true;
    const hay = [e.id, e.label, ...(aliases.get(e.id) ?? [])].join(" ").toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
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

interface Source {
  file: string;
  data: Record<string, unknown>;
}

async function merge(args: string[]): Promise<number> {
  const { positional, options } = parseArgs(args, ["out", "meta", "cache-dir"]);
  const outOption = options.get("out");
  const metaOption = options.get("meta");
  if (outOption === undefined) throw new UsageError("--out <diagram.json> is required");
  if (metaOption === undefined) throw new UsageError("--meta <meta.json> is required");
  if (positional.length === 0) throw new UsageError("expected at least one fragment file");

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
    sources.push({ file, data: input.value });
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
  const result = validateDiagram(diagram, (id) => catalog.resolve(id) !== undefined);
  for (const issue of result.issues) console.log(issueLine(issue));
  const errors = result.issues.filter((i) => severity(i) === "error").length;
  const warnings = result.issues.length - errors;
  if (!result.ok) {
    console.log(`Not merged: ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}. Nothing was written.`);
    return EXIT_INVALID;
  }

  const out = resolve(outOption);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(diagram, null, 2) + "\n");
  const d = result.diagram!;
  console.log(
    `Wrote ${out}: ${d.nodes.length} nodes, ${d.groups.length} groups, ${d.edges.length} edges` +
      `${warnings ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}.`,
  );
  return 0;
}

const commands: Record<string, Command> = {
  render: {
    summary: "Render a diagram JSON file to png, jpeg, html or pptx",
    usage: "render <diagram.json> --out <dir> [--formats png,jpeg,html,pptx] [--cache-dir <dir>]",
    run: render,
  },
  validate: {
    summary: "Validate a diagram JSON file against the schema",
    usage: "validate <diagram.json> [--cache-dir <dir>]",
    run: validate,
  },
  "list-icons": {
    summary: "List catalog icon IDs of one provider (sorted), optionally filtered",
    usage: "list-icons --provider <azure|aws|gcp|onprem|generic> [--query <text>] [--limit <n>] [--labels] [--cache-dir <dir>]",
    run: listIcons,
  },
  merge: {
    summary: "Merge specialist fragments into one validated diagram file",
    usage: "merge --out <diagram.json> --meta <meta.json> <fragment.json>... [--cache-dir <dir>]",
    run: merge,
  },
  "setup-icons": {
    summary: "Download and prepare cloud provider icon packs",
    usage: "setup-icons [--cache-dir <dir>]",
    run: setupIcons,
  },
};

function helpText(): string {
  const lines = ["Usage: cloud-architect <command> [options]", "", "Commands:"];
  for (const [name, c] of Object.entries(commands)) {
    lines.push(`  ${name.padEnd(12)}${c.summary}`, `  ${"".padEnd(12)}  ${c.usage}`);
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
    console.error(`${name}: ${err.message}\nUsage: cloud-architect ${command.usage}`);
    return EXIT_USAGE;
  }
}

/**
 * Runs `mainFn` and turns an unexpected error into a one-line message and exit code 1
 * (the stack is printed only when CLOUD_ARCHITECT_DEBUG is set).
 */
export async function runCli(argv: string[], mainFn: (argv: string[]) => Promise<number> = main): Promise<number> {
  try {
    return await mainFn(argv);
  } catch (err) {
    const debug = Boolean(process.env.CLOUD_ARCHITECT_DEBUG);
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
