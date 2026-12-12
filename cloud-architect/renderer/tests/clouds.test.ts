import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import { XMLValidator } from "fast-xml-parser";
import { main } from "../src/cli.js";
import { buildCatalog, defaultAliasesPath } from "../src/icons/catalog.js";
import { layoutDiagram } from "../src/layout.js";
import { DiagramSchema, type Diagram } from "../src/schema.js";
import { renderSvg } from "../src/svg.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXDIR = join(here, "fixtures");
const REAL_CACHE = fileURLToPath(
  new URL("../../../.superpowers/sdd/2026-12-09-solution-architecture-plugin/icon-cache", import.meta.url),
);
const HAVE_REAL = existsSync(REAL_CACHE);
const agentsDir = join(here, "..", "..", "agents");
const reference = readFileSync(join(here, "..", "..", "skills", "architect", "reference.md"), "utf8");

const FIXTURES = ["aws-three-tier", "gcp-data-platform", "multicloud-hybrid"] as const;
const load = (name: string): Diagram => JSON.parse(readFileSync(join(FIXDIR, `${name}.json`), "utf8")) as Diagram;
const fixtures = Object.fromEntries(FIXTURES.map((f) => [f, load(f)])) as Record<(typeof FIXTURES)[number], Diagram>;

let base: string;
let cache: string;
let n = 0;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ca clouds Größe "));
  cache = join(base, "icon cache");
  const icons = [
    ...FIXTURES.flatMap((f) => fixtures[f].nodes.map((x) => x.icon)),
    ...exampleIcons(),
  ];
  writeStubIconCache(cache, icons);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

function capture() {
  const c = { out: "", err: "" };
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (c.out += a.join(" ") + "\n"));
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  return c;
}
function writeJson(name: string, value: unknown): string {
  const dir = join(base, `${n++} d ü`);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(value));
  return p;
}

// ---------------------------------------------------------------------------
// Fixtures

describe.each(FIXTURES)("fixture %s", (name) => {
  const d = fixtures[name];
  const file = join(FIXDIR, `${name}.json`);

  it("parses with the schema and is a client-sensible size", () => {
    expect(DiagramSchema.safeParse(d).success).toBe(true);
    expect(d.nodes.length).toBeGreaterThanOrEqual(20);
    expect(d.nodes.length).toBeLessThanOrEqual(48);
    expect(d.edges.length).toBeGreaterThanOrEqual(15);
    expect(d.edges.length).toBeLessThanOrEqual(36);
    expect(d.edges.some((e) => e.style === "dashed")).toBe(true);
    expect(d.edges.some((e) => e.style !== "dashed")).toBe(true);
    for (const e of d.edges) expect(e.label?.length, e.id).toBeGreaterThan(1);
  });

  it("has a note on every node and every text section filled", () => {
    for (const x of d.nodes) expect(x.note?.length, x.id).toBeGreaterThan(20);
    for (const k of ["requirements", "useCases", "assumptions", "risks", "openQuestions", "securityNotes", "costNotes"] as const) {
      expect(d[k].length, k).toBeGreaterThan(0);
    }
    expect(d.summary.length).toBeGreaterThan(40);
  });

  it("nests groups three or four levels deep", () => {
    const byId = new Map(d.groups.map((g) => [g.id, g]));
    const depth = (id: string): number => {
      const g = byId.get(id);
      return g ? 1 + Math.max(0, ...g.children.map(depth)) : 0;
    };
    const childIds = new Set(d.groups.flatMap((g) => g.children));
    const roots = d.groups.filter((g) => !childIds.has(g.id));
    const max = Math.max(...roots.map((g) => depth(g.id)));
    expect(max).toBeGreaterThanOrEqual(3);
    expect(max).toBeLessThanOrEqual(5);
  });

  it("uses a neutral shape only with a 'no official icon' assumption naming it", () => {
    const neutral = d.nodes.filter((x) => /^(generic|onprem)\./.test(x.icon) && !["generic.user", "generic.internet", "onprem.datacenter"].includes(x.icon));
    const text = d.assumptions.join("\n");
    for (const x of neutral) expect(text, x.id).toMatch(/no official icon: /);
  });

  it("validates offline against a stub catalog built from its own icon list", async () => {
    const c = capture();
    expect(await main(["validate", file, "--cache-dir", cache]), c.out + c.err).toBe(0);
    expect(c.out + c.err).not.toMatch(/unknown-icon|warning/);
  });

  it.skipIf(!HAVE_REAL)("validates ok with 0 unknown icons against the REAL catalog", async () => {
    const c = capture();
    expect(await main(["validate", file, "--cache-dir", REAL_CACHE]), c.out + c.err).toBe(0);
    expect(c.out + c.err).not.toMatch(/unknown-icon|warning/);
    expect(c.out).toMatch(/Diagram is valid\./);
  });

  it(
    "renders all four formats offline with the stub cache; the PPTX opens and its slides are well-formed",
    async () => {
      const out = join(base, `${n++} out`);
      const c = capture();
      expect(await main(["render", file, "--formats", "png,jpeg,html,pptx", "--out", out, "--cache-dir", cache]), c.err).toBe(0);
      expect(c.out + c.err).not.toMatch(/missing icon/i);
      const files = readdirSync(out);
      expect(files.map((f) => f.split(".").pop()).sort()).toEqual(["html", "jpeg", "png", "pptx"]);
      for (const f of files) expect(readFileSync(join(out, f)).length, f).toBeGreaterThan(1000);
      const pptx = readFileSync(join(out, files.find((f) => f.endsWith(".pptx"))!));
      const zip = unzipSync(new Uint8Array(pptx));
      const slideNames = Object.keys(zip).filter((s) => /^ppt\/slides\/slide\d+\.xml$/.test(s));
      expect(slideNames.length).toBeGreaterThan(0);
      for (const s of slideNames) expect(XMLValidator.validate(strFromU8(zip[s])), s).toBe(true);
    },
    60000,
  );
});

describe("multicloud-hybrid fixture", () => {
  const d = fixtures["multicloud-hybrid"];

  it("has groups of at least three providers, including azure, aws and onprem", () => {
    const providers = new Set(d.groups.map((g) => g.provider));
    expect(providers.size).toBeGreaterThanOrEqual(3);
    for (const p of ["azure", "aws", "onprem"]) expect(providers.has(p as "azure"), p).toBe(true);
  });

  it("keeps every cloud node inside a group of its own provider and links clouds with labelled edges", () => {
    const parent = new Map<string, string>();
    for (const g of d.groups) for (const c of g.children) parent.set(c, g.id);
    const gById = new Map(d.groups.map((g) => [g.id, g]));
    const providerOf = (id: string): string | undefined => {
      for (let p = parent.get(id); p; p = parent.get(p)) {
        const g = gById.get(p)!;
        if (g.provider !== "generic") return g.provider;
      }
      return undefined;
    };
    for (const x of d.nodes) {
      const iconProvider = x.icon.split(".")[0];
      if (["azure", "aws", "gcp"].includes(iconProvider)) expect(providerOf(x.id), `${x.id} (${x.icon})`).toBe(iconProvider);
    }
    const cross = d.edges.filter((e) => providerOf(e.from) && providerOf(e.to) && providerOf(e.from) !== providerOf(e.to));
    expect(cross.length).toBeGreaterThanOrEqual(2);
    for (const e of cross) expect(e.label, e.id).toMatch(/VPN|ExpressRoute|Direct Connect|Interconnect|federation|SAML|SCIM|OIDC|log|metric|replicat|sync/i);
  });

  it("has a shared identity and central monitoring", () => {
    const text = d.nodes.map((x) => `${x.label} ${x.icon}`).join(" ");
    expect(text).toMatch(/Entra/i);
    expect(text).toMatch(/Identity Center/i);
    expect(d.nodes.some((x) => /monitor|log|sentinel|grafana/i.test(x.label))).toBe(true);
  });

  it("the SVG contains every provider's border colour", async () => {
    const dir = join(base, `${n++} svg`);
    mkdirSync(dir, { recursive: true });
    const catalog = buildCatalog(cache, defaultAliasesPath());
    const layout = await layoutDiagram(d);
    const { svg } = renderSvg(d, layout, catalog);
    const used = new Set(d.groups.map((g) => g.provider));
    const colours: Record<string, string> = { azure: "#0078D4", aws: "#FF9900", gcp: "#4285F4", onprem: "#6B7280" };
    for (const [p, col] of Object.entries(colours)) {
      if (used.has(p as "azure")) expect(svg, p).toContain(`stroke="${col}"`);
    }
    for (const p of ["azure", "aws", "onprem"]) expect(used.has(p as "azure")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Aliases

type AliasMap = Record<string, Record<string, string>>;
const aliasFile = JSON.parse(readFileSync(defaultAliasesPath(), "utf8")) as AliasMap;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();

describe("aliases cover the common services of each cloud", () => {
  it.each(["azure", "aws", "gcp"])("%s has at least 140 aliases, each with the provider's own id prefix", (p) => {
    const entries = Object.entries(aliasFile[p]);
    expect(entries.length).toBeGreaterThanOrEqual(140);
    for (const [name, id] of entries) expect(id.startsWith(`${p}.`), `${name} -> ${id}`).toBe(true);
  });

  it("names that carry a vendor are filed under that vendor", () => {
    const vendor: [RegExp, string][] = [[/^(azure|microsoft|entra)\b/i, "azure"], [/^(aws|amazon)\b/i, "aws"], [/^google\b/i, "gcp"]];
    for (const [section, map] of Object.entries(aliasFile)) {
      for (const name of Object.keys(map)) for (const [re, want] of vendor) if (re.test(name)) expect(section, name).toBe(want);
    }
  });

  it("spoken forms and abbreviations resolve", () => {
    const wanted: Record<string, string> = {
      EKS: "aws", "Elastic Kubernetes Service": "aws", S3: "aws", "Transit Gateway": "aws", "Route 53": "aws", ALB: "aws",
      GKE: "gcp", BigQuery: "gcp", "Cloud Run": "gcp", "Pub/Sub": "gcp", "Cloud Interconnect": "gcp",
      AKS: "azure", "Kubernetes Service": "azure", "Key Vault": "azure", ExpressRoute: "azure",
    };
    const all = new Map<string, string>();
    for (const [section, map] of Object.entries(aliasFile)) for (const [k, v] of Object.entries(map)) all.set(norm(k), `${section}:${v}`);
    for (const [name, p] of Object.entries(wanted)) expect(all.get(norm(name)), name).toMatch(new RegExp(`^${p}:${p}\\.`));
  });

  it("the audited fixes: no generic shape where an official Azure icon exists", () => {
    const find = (name: string) => {
      for (const [section, map] of Object.entries(aliasFile)) for (const [k, v] of Object.entries(map)) if (norm(k) === norm(name)) return `${section}:${v}`;
    };
    expect(find("Virtual network")).toBe("azure:azure.virtual-network");
    expect(find("API management")).toBe("azure:azure.api-management-service");
    expect(find("Web application firewall")).toBe("azure:azure.web-application-firewall-policies-waf");
    expect(find("Function app")).toBe("azure:azure.function-app");
    expect(find("WAF")).toBeUndefined();
  });
});

// Neutral concept words that several vendors use for their general icons: allowed to point at a generic shape.
const GENERIC_CONCEPTS = new Set(
  ["User", "Users", "Client", "Internet", "Database", "SQL", "Server", "Host", "Security", "Monitor", "Dashboard", "Alerts", "API", "API gateway"].map(norm),
);

describe.skipIf(!HAVE_REAL)("aliases against the REAL icon packs", () => {
  const catalog = buildCatalog(REAL_CACHE, defaultAliasesPath());
  const official = catalog.list().filter((e) => ["azure", "aws", "gcp"].includes(e.provider));

  it("every alias target exists in the installed packs", () => {
    for (const [section, map] of Object.entries(aliasFile)) for (const [name, id] of Object.entries(map)) expect(catalog.has(id), `${section}: ${name} -> ${id}`).toBe(true);
  });

  it("every alias resolves to its own target", () => {
    for (const map of Object.values(aliasFile)) for (const [name, id] of Object.entries(map)) expect(catalog.resolve(name)?.id, name).toBe(id);
  });

  it("no generic or on-prem alias is the exact name of an official icon, except neutral concept words", () => {
    const labels = new Set(official.flatMap((e) => [norm(e.label), norm(e.id.slice(e.id.indexOf(".") + 1).replace(/-/g, " "))]));
    for (const section of ["generic", "onprem"]) {
      for (const [name, id] of Object.entries(aliasFile[section])) {
        if (labels.has(norm(name))) expect(GENERIC_CONCEPTS.has(norm(name)), `${section}: "${name}" -> ${id} hides an official icon`).toBe(true);
      }
    }
  });

  it("the services the fixtures name are findable by their human names", () => {
    for (const [name, id] of Object.entries({
      "Elastic Kubernetes Service": "aws.elastic-kubernetes-service",
      "Transit Gateway": "aws.transit-gateway",
      "Google Cloud Storage": "gcp.cloud-storage",
      "Virtual network": "azure.virtual-network",
    })) expect(catalog.resolve(name)?.id).toBe(id);
  });
});

// ---------------------------------------------------------------------------
// Provider patterns in the agent prompts, vocabulary in reference.md

const SPECIALISTS = ["network-topology", "identity-security", "compute-data", "ops-cost-review"];
const agentBody = (name: string) => readFileSync(join(agentsDir, `${name}.md`), "utf8");

function section(text: string, heading: string): string {
  const m = text.match(new RegExp(`^## ${heading}\\s*$([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m"));
  return m ? m[1] : "";
}

describe.each(SPECIALISTS)("%s: provider patterns", (name) => {
  const body = agentBody(name);
  const s = section(body, "Provider patterns");

  it("has a concise Provider patterns section naming every provider", () => {
    expect(s.length).toBeGreaterThan(200);
    expect(s.trim().split("\n").length).toBeLessThanOrEqual(45);
    for (const p of ["Azure", "AWS", "GCP", "On-prem", "Multi-cloud"]) expect(s, p).toContain(p);
  });

  it("restricts icons to the skeleton's providers and keeps multi-cloud resources in their provider's groups", () => {
    expect(s).toMatch(/skeleton'?s? providers|providers? (named )?in the skeleton|providers in the skeleton/i);
    expect(s).toMatch(/list-icons/);
    expect(s).toMatch(/labelled edges?|labelled edge/i);
  });

  it("has no price numbers in the section", () => {
    expect(s).not.toMatch(/[$€£]\s?\d|\d\s?(USD|EUR)\b/);
  });
});

describe.each(["network-topology", "compute-data"])("%s: provider-neutral icon rules", (name) => {
  it("rule 1 has no leftover Azure or Entra example text", () => {
    const body = agentBody(name);
    const rule1 = body.slice(body.indexOf("1. **Only catalog icons."), body.indexOf("2. **IDs."));
    expect(rule1.length).toBeGreaterThan(500);
    const withoutList = rule1.replace(/--provider. is one of[^\n]*/, "");
    expect(withoutList).not.toMatch(/Entra|Azure|azure/);
    expect(rule1).toMatch(/no official icon: /);
  });
});

// The vocabulary table in reference.md: `| Provider | Kind | ... |`
function vocabulary(): Record<string, Set<string>> {
  const sec = section(reference, "Group kind vocabulary");
  const out: Record<string, Set<string>> = {};
  for (const line of sec.split("\n")) {
    const m = line.match(/^\|\s*([A-Za-z-]+)\s*\|\s*(.+?)\s*\|/);
    if (!m || /^-+$/.test(m[1]) || m[1] === "Provider") continue;
    out[m[1].toLowerCase()] = new Set([...m[2].matchAll(/`([a-z0-9-]+)`/g)].map((k) => k[1]));
  }
  return out;
}

interface SkeletonEx {
  groups: { id: string; label: string; provider: string; kind: string; children: string[] }[];
  knownNodes: { id: string; label: string }[];
}
const block = (tag: string): string | undefined => reference.match(new RegExp("```json " + tag + "\\r?\\n([\\s\\S]*?)```"))?.[1];
const SKELETONS = ["skeleton", "aws-skeleton", "gcp-skeleton", "multicloud-skeleton"] as const;
const skeletonOf = (tag: string) => JSON.parse(block(tag)!) as SkeletonEx;
const FRAGMENTS = ["aws-network", "gcp-network"] as const;
const fragmentSkeleton: Record<(typeof FRAGMENTS)[number], string> = {
  "aws-network": "aws-skeleton",
  "gcp-network": "gcp-skeleton",
};
function exampleIcons(): string[] {
  return FRAGMENTS.flatMap((t) => {
    const b = block(t);
    return b ? (JSON.parse(b) as { nodes: { icon: string }[] }).nodes.map((x) => x.icon) : [];
  });
}

describe("reference.md: group kind vocabulary", () => {
  const vocab = vocabulary();

  it("lists the canonical kinds of Azure, AWS, GCP and on-prem", () => {
    const want: Record<string, string[]> = {
      azure: ["tenant", "management-group", "subscription", "region", "vnet", "subnet"],
      aws: ["organization", "ou", "account", "region", "vpc", "az", "subnet-public", "subnet-private", "subnet-data"],
      gcp: ["organization", "folder", "project", "region", "vpc", "subnet"],
      onprem: ["datacenter", "site"],
    };
    for (const [p, kinds] of Object.entries(want)) for (const k of kinds) expect(vocab[p]?.has(k), `${p}/${k}`).toBe(true);
    expect(vocab.generic).toBeDefined();
  });

  it("covers every kind used by the skeleton examples", () => {
    for (const tag of SKELETONS) {
      for (const g of skeletonOf(tag).groups) expect(vocab[g.provider]?.has(g.kind), `${tag}: ${g.provider}/${g.kind}`).toBe(true);
    }
  });

  it("covers every kind used by all four fixtures", () => {
    for (const d of [load("azure-landing-zone"), ...FIXTURES.map((f) => fixtures[f])]) {
      for (const g of d.groups) expect(vocab[g.provider]?.has(g.kind), `${d.title}: ${g.id} ${g.provider}/${g.kind}`).toBe(true);
    }
  });
});

describe("reference.md: AWS, GCP and multi-cloud skeletons and network fragments", () => {
  it.each(SKELETONS.slice(1))("%s has the documented shape", (tag) => {
    const sk = skeletonOf(tag);
    expect(sk.groups.length).toBeGreaterThan(3);
    expect(sk.groups.length).toBeLessThan(16);
    for (const g of sk.groups) expect(Object.keys(g).sort()).toEqual(["children", "id", "kind", "label", "provider"]);
    const ids = new Set(sk.groups.map((g) => g.id));
    for (const g of sk.groups) for (const c of g.children) expect(ids.has(c), `${g.id} child ${c}`).toBe(true);
    for (const k of sk.knownNodes) expect(k.id).toMatch(/^(net|sec|app)-/);
    expect(sk.knownNodes.map((k) => k.id)).toEqual(expect.arrayContaining(["net-users", "net-internet"]));
  });

  it("the multi-cloud skeleton has groups of three providers side by side and cross-cloud link nodes under net-", () => {
    const sk = skeletonOf("multicloud-skeleton");
    expect(new Set(sk.groups.map((g) => g.provider)).size).toBeGreaterThanOrEqual(3);
    expect(sk.knownNodes.filter((k) => k.id.startsWith("net-")).length).toBeGreaterThanOrEqual(4);
    expect(sk.knownNodes.map((k) => k.label).join(" ")).toMatch(/VPN|ExpressRoute|Direct Connect|Interconnect/);
  });

  it.each(FRAGMENTS)("%s passes check-fragment --skeleton --prefix net- and merges with --skeleton", async (tag) => {
    const fragment = JSON.parse(block(tag)!) as Record<string, { id: string }[]>;
    expect(Object.keys(fragment).sort()).toEqual(["assumptions", "costNotes", "edges", "groups", "nodes", "openQuestions", "risks", "securityNotes"]);
    const skTag = fragmentSkeleton[tag];
    const sk = skeletonOf(skTag);
    const skPath = writeJson("skeleton.json", sk);
    for (const x of [...fragment.nodes, ...fragment.edges]) expect(x.id.startsWith("net-"), x.id).toBe(true);
    for (const x of fragment.nodes as unknown as { id: string; note?: string }[]) expect(x.note?.length, x.id).toBeGreaterThan(10);

    const c = capture();
    const code = await main(["check-fragment", writeJson("net.json", fragment), "--skeleton", skPath, "--prefix", "net-", "--cache-dir", cache]);
    expect(code, c.out + c.err).toBe(0);
    expect(c.out + c.err).not.toMatch(/^error/m);
    vi.restoreAllMocks();

    // companion fragments for the other prefixes, generated from the skeleton's knownNodes (tests only)
    const companions = (["sec-", "app-"] as const).map((prefix) => ({
      nodes: sk.knownNodes
        .filter((k) => k.id.startsWith(prefix))
        .map((k) => ({ id: k.id, label: k.label, icon: "generic.service", note: `The ${k.label} promised by the skeleton, created here for the test.` })),
      groups: sk.groups.map((g) => ({ ...g, children: [] as string[] })).slice(0, 0),
      edges: [],
      assumptions: [],
      risks: [],
      openQuestions: [],
      securityNotes: [],
      costNotes: [],
    }));
    const meta = writeJson("meta.json", { title: "Example", summary: "Example.", requirements: ["R"], useCases: ["U"] });
    const out = join(base, `${n++} merged`, "diagram.json");
    const c2 = capture();
    const code2 = await main([
      "merge", "--out", out, "--meta", meta, "--skeleton", skPath,
      writeJson("f0.json", fragment), ...companions.map((f, i) => writeJson(`f${i + 1}.json`, f)), "--cache-dir", cache,
    ]);
    expect(code2, c2.out + c2.err).toBe(0);
    const diagram = JSON.parse(readFileSync(out, "utf8")) as Diagram;
    const nodeIds = new Set(diagram.nodes.map((x) => x.id));
    for (const k of sk.knownNodes) expect(nodeIds.has(k.id), k.id).toBe(true);
    for (const g of sk.groups) expect(diagram.groups.some((x) => x.id === g.id), g.id).toBe(true);
  });
});
