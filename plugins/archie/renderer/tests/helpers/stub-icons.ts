import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildCatalog, defaultAliasesPath } from "../../src/icons/catalog.js";
import { loadSources, packName } from "../../src/icons/fetch.js";

const CLOUDS = ["azure", "aws", "gcp"] as const;
type Cloud = (typeof CLOUDS)[number];

const PALETTE = ["#0078d4", "#ff9900", "#4285f4", "#107c10", "#8661c5", "#d83b01"];

/** A small, recognisable placeholder: a coloured rounded square with a white inner shape. */
function placeholderSvg(id: string, i: number): string {
  const color = PALETTE[i % PALETTE.length];
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><title>${id}</title>` +
    `<rect x="1" y="1" width="16" height="16" rx="3" fill="${color}"/>` +
    `<circle cx="9" cy="9" r="4" fill="#ffffff"/></svg>`
  );
}

/**
 * Writes a fake icon cache into `cacheDir` that looks fully installed to `ensureIconPacks` (one
 * `<provider>/<pack name>/.pack.json` marker per shipped source URL, so no download is attempted) and
 * that `buildCatalog` turns into exactly the given cloud icon IDs (one placeholder SVG per ID).
 * Built-in IDs (`generic.*`, `onprem.*`) need no file and are skipped. Throws when an ID cannot be
 * produced from a file name, so a test never silently renders a generic shape.
 */
export function writeStubIconCache(cacheDir: string, iconIds: Iterable<string>): void {
  const sources = loadSources();
  const firstPack = new Map<Cloud, string>();
  for (const s of sources) {
    const dir = join(cacheDir, s.provider, packName(s.url));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".pack.json"), JSON.stringify({ url: s.url, licenceUrl: s.licenceUrl, stub: true }));
    if (!firstPack.has(s.provider)) firstPack.set(s.provider, dir);
  }

  const wanted = [...new Set(iconIds)].filter((id) => CLOUDS.includes(id.split(".")[0] as Cloud));
  wanted.forEach((id, i) => {
    const [provider, local] = [id.slice(0, id.indexOf(".")) as Cloud, id.slice(id.indexOf(".") + 1)];
    const dir = firstPack.get(provider);
    if (!dir || !local) throw new Error(`stub icons: cannot place "${id}"`);
    writeFileSync(join(dir, `${local}.svg`), placeholderSvg(id, i));
  });

  const catalog = buildCatalog(cacheDir, defaultAliasesPath());
  const missing = wanted.filter((id) => !catalog.has(id));
  if (missing.length) throw new Error(`stub icons: file names do not map back to ${missing.join(", ")}`);
}

/** Every icon ID used by the nodes of a diagram JSON value. */
export function iconIdsOf(diagram: { nodes: { icon: string }[] }): string[] {
  return diagram.nodes.map((n) => n.icon);
}
