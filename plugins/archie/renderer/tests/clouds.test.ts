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
  new URL("../../../../../.superpowers/sdd/2026-12-09-solution-architecture-plugin/icon-cache", import.meta.url),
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
    if (name === "ops-cost-review") expect(s).toMatch(/emit no edges/);
    else expect(s).toMatch(/labelled edges?/i);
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
  knownNodes: { id: string; label: string; group?: string }[];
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
    expect(c.out + c.err).not.toMatch(/known-node-group-mismatch/);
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

// ---------------------------------------------------------------------------
// Fix round 1: arrow direction, truthful relationships, one vocabulary, ambiguous names

const ALL_FIXTURES = ["azure-landing-zone", ...FIXTURES] as const;
const allDiagrams = Object.fromEntries(ALL_FIXTURES.map((f) => [f, load(f)])) as Record<(typeof ALL_FIXTURES)[number], Diagram>;
const STORE_ICON = /bigquery|bucket|simple-storage|cloud-storage|storage-account|database|sql|rds|dynamodb|redis|elasticache|key-vault|key-management|secret|queue|pubsub|cosmos|cache/;
// An initiator-style label must not leave a data store or key store (the store is the server, not the client).
const INITIATOR_LABEL = /^(reads|queries|sql queries|calls|connects|pulls|fetches|signs? in)\b/i;

describe.each(ALL_FIXTURES)("arrow direction in %s", (name) => {
  const d = allDiagrams[name];
  const icon = new Map(d.nodes.map((x) => [x.id, x.icon]));
  it("initiator labels never start at a store or key service", () => {
    for (const e of d.edges) {
      if (INITIATOR_LABEL.test(e.label ?? "")) expect(STORE_ICON.test(icon.get(e.from)!), `${e.id}: ${e.from} -> ${e.to} (${e.label})`).toBe(false);
    }
  });
  it("edge labels are short enough not to be clipped", () => {
    for (const e of d.edges) expect((e.label ?? "").length, e.id).toBeLessThanOrEqual(30);
  });
});

function parentMap(d: Diagram) {
  const parent = new Map<string, string>();
  for (const g of d.groups) for (const c of g.children) parent.set(c, g.id);
  const byId = new Map(d.groups.map((g) => [g.id, g]));
  const ancestors = (id: string) => {
    const out: Diagram["groups"] = [];
    for (let p = parent.get(id); p; p = parent.get(p)) out.push(byId.get(p)!);
    return out;
  };
  return { ancestors };
}

describe("truthful relationships", () => {
  it("AWS: the database key lives in the database's account, and a public ALB has an internet gateway in its VPC", () => {
    const d = fixtures["aws-three-tier"];
    const { ancestors } = parentMap(d);
    const account = (id: string) => ancestors(id).find((g) => g.kind === "account")?.id;
    for (const e of d.edges.filter((x) => /key/i.test(x.label ?? ""))) expect(account(e.from), e.id).toBe(account(e.to));
    const alb = d.nodes.find((x) => x.icon.includes("application-load-balancer"))!;
    const vpc = ancestors(alb.id).find((g) => g.kind === "vpc")!;
    const inside = (g: Diagram["groups"][number]): string[] =>
      g.children.flatMap((c) => {
        const sub = d.groups.find((x) => x.id === c);
        return sub ? inside(sub) : [c];
      });
    expect(inside(vpc).some((id) => d.nodes.find((x) => x.id === id)?.icon === "aws.vpc-internet-gateway")).toBe(true);
  });

  it("AWS: Direct Connect, VPN and Transit Gateway are not VPC resources", () => {
    for (const f of ["aws-three-tier", "multicloud-hybrid"] as const) {
      const d = fixtures[f];
      const { ancestors } = parentMap(d);
      for (const x of d.nodes.filter((n2) => ["aws.direct-connect", "aws.site-to-site-vpn", "aws.transit-gateway"].includes(n2.icon))) {
        expect(ancestors(x.id).some((g) => g.kind === "vpc"), `${f}: ${x.id}`).toBe(false);
      }
    }
  });

  it("multi-cloud: ExpressRoute circuit, an AWS management account, Interconnect ends at a router, no VLAN labels", () => {
    const d = fixtures["multicloud-hybrid"];
    const { ancestors } = parentMap(d);
    expect(d.nodes.some((x) => x.icon === "azure.expressroute-circuit")).toBe(true);
    // the circuit terminates on an ExpressRoute gateway in the hub VNet, never straight on the firewall
    const circuit = d.nodes.find((x) => x.icon === "azure.expressroute-circuit")!;
    const out = d.edges.filter((e) => e.from === circuit.id).map((e) => d.nodes.find((x) => x.id === e.to)!);
    expect(out.map((x) => x.icon)).toEqual(["azure.virtual-network-gateway"]);
    expect(out[0].label).toMatch(/ExpressRoute gateway/);
    expect(d.edges.some((e) => e.from === out[0].id && d.nodes.find((x) => x.id === e.to)!.icon === "azure.firewall")).toBe(true);
    const idc = d.nodes.find((x) => x.icon === "aws.iam-identity-center")!;
    expect(ancestors(idc.id)[0].kind).toBe("account");
    expect(ancestors(idc.id)[0].label).toMatch(/management/i);
    for (const dd of [d, fixtures["gcp-data-platform"]]) {
      const iconOf = new Map(dd.nodes.map((x) => [x.id, x.icon]));
      const ic = dd.nodes.filter((x) => x.icon === "gcp.cloud-interconnect").map((x) => x.id);
      expect(ic.length).toBeGreaterThan(0);
      for (const e of dd.edges.filter((x) => ic.includes(x.from))) expect(iconOf.get(e.to), e.id).toBe("gcp.cloud-router");
      for (const e of dd.edges) expect(e.label ?? "", e.id).not.toMatch(/VLAN/);
    }
  });
});

describe("prompts: ownership of cross-cloud edges, arrow direction, one kind vocabulary", () => {
  const bodies = Object.fromEntries([...SPECIALISTS, "composer"].map((a) => [a, agentBody(a)]));
  const multi = (a: string) => bodies[a].match(/^- \*\*Multi-cloud\.\*\*.*$/m)?.[0] ?? "";

  it("each specialist's multi-cloud line states what it owns, consistently", () => {
    expect(multi("network-topology")).toMatch(/own the cross-cloud NETWORK links/);
    expect(multi("network-topology")).not.toMatch(/other specialists never connect clouds/);
    expect(multi("identity-security")).toMatch(/own the cross-cloud IDENTITY edges/);
    expect(multi("compute-data")).toMatch(/cross-cloud DATA edges/);
    expect(multi("ops-cost-review")).toMatch(/You emit no edges/);
    expect(multi("ops-cost-review")).not.toMatch(/labelled edges between/);
    expect(bodies["composer"]).toMatch(/cross-cloud log-forwarding edges between existing monitoring nodes only/);
  });

  it("the arrow-direction rule is in the three edge-drawing specialists, the composer and reference.md", () => {
    for (const a of ["network-topology", "identity-security", "compute-data"]) expect(bodies[a], a).toMatch(/\*\*Arrow direction\.\*\* The arrow points from the party that initiates/);
    expect(bodies["composer"]).toMatch(/Arrow direction: from the party that initiates/);
    expect(reference).toMatch(/## Arrow direction/);
    expect(reference).toMatch(/follows the data flow/);
  });

  it("every kind in the reference.md vocabulary appears in the specialists' kind lines", () => {
    const text = SPECIALISTS.map((a) => bodies[a].split("\n").filter((l) => /^- \*\*Group kinds\.\*\*/.test(l)).join("\n")).join("\n");
    for (const [p, kinds] of Object.entries(vocabulary())) for (const k of kinds) expect(text, `${p}/${k}`).toContain("`" + k + "`");
  });

  it("compute-data rule 4 has no Azure-specific example", () => {
    expect(bodies["compute-data"].match(/^4\. \*\*Client-friendly notes\.\*\*.*$/m)![0]).not.toMatch(/AKS|Azure/);
  });
});

describe.skipIf(!HAVE_REAL)("names: no cross-vendor ambiguity (REAL packs)", () => {
  const catalog = buildCatalog(REAL_CACHE, defaultAliasesPath());
  const official = catalog.list().filter((e) => ["azure", "aws", "gcp"].includes(e.provider));
  const forms = (e: { id: string; label: string }) => new Set([norm(e.label), norm(e.id.slice(e.id.indexOf(".") + 1).replace(/-/g, " "))]);

  it("no vendor name is the exact name of an icon of a different provider", () => {
    for (const p of ["azure", "aws", "gcp"]) {
      for (const [name, id] of Object.entries(aliasFile[p])) {
        for (const e of official.filter((x) => x.provider !== p)) expect(forms(e).has(norm(name)), `${p}: "${name}" -> ${id} is also ${e.id}`).toBe(false);
      }
    }
  });

  it("a name never points away from the same-provider icon that carries exactly that label", () => {
    for (const p of ["azure", "aws", "gcp"]) {
      for (const [name, id] of Object.entries(aliasFile[p])) {
        const exact = official.filter((e) => e.provider === p && (norm(e.label) === norm(name) || norm(e.label) === norm(name) + "s"));
        if (exact.length) expect(exact.map((e) => e.id), `${p}: "${name}"`).toContain(id);
      }
    }
  });

  it("popular bare names resolve to the official icon", () => {
    const want: Record<string, string> = {
      "Event Hubs": "azure.event-hub", "Event Grid": "azure.event-grid-topic", "Logic Apps": "azure.logic-app", "Data Factory": "azure.data-factory",
      "Log Analytics": "azure.log-analytics-workspace", "Private Link": "azure.private-link", "Traffic Manager": "azure.traffic-manager-profile", "VPN Gateway": "azure.virtual-network-gateway",
      Cognito: "aws.cognito", Athena: "aws.athena", EventBridge: "aws.eventbridge", Kinesis: "aws.kinesis", Redshift: "aws.redshift", OpenSearch: "aws.opensearch-service",
      ElastiCache: "aws.elasticache", EFS: "aws.efs", SageMaker: "aws.sagemaker", Bedrock: "aws.bedrock", "NAT Gateway": "aws.vpc-nat-gateway", "Internet Gateway": "aws.vpc-internet-gateway",
      "VPC endpoint": "aws.vpc-endpoints", PrivateLink: "aws.privatelink", "IAM Identity Center": "aws.iam-identity-center", "AWS KMS": "aws.key-management-service",
      "Azure Machine Learning": "azure.azure-machine-learning", "Google Kubernetes Engine": "gcp.google-kubernetes-engine",
    };
    for (const [name, id] of Object.entries(want)) expect(catalog.resolve(name)?.id, name).toBe(id);
    for (const gone of ["Key Management Service", "Identity and Access Management", "Pubsub", "WAF"]) expect(catalog.resolve(gone), gone).toBeUndefined();
  });
});

describe("reference.md skeleton examples carry group hints", () => {
  it.each(SKELETONS)("%s: every known node has a valid group hint except the global ones", (tag) => {
    const sk = skeletonOf(tag);
    const ids = new Set(sk.groups.map((g) => g.id));
    for (const k of sk.knownNodes) {
      if (k.id === "net-users" || k.id === "net-internet") {
        expect(k.group, k.id).toBeUndefined();
      } else {
        expect(k.group, k.id).toBeDefined();
        expect(ids.has(k.group!), `${k.id} -> ${k.group}`).toBe(true);
      }
    }
  });
});

// The ids and gaps named in the prompts are checked against the REAL catalog when it is available.
describe.skipIf(!HAVE_REAL)("prompt claims about icons (REAL packs)", () => {
  async function ids(provider: string, query: string): Promise<string[]> {
    const c = capture();
    const code = await main(["list-icons", "--provider", provider, "--query", query, "--limit", "100", "--cache-dir", REAL_CACHE]);
    const out = c.out;
    vi.restoreAllMocks();
    expect(code === 0 || code === 1).toBe(true);
    return out.split("\n").map((l) => l.split("\t")[0].trim()).filter(Boolean);
  }
  it.each([
    ["azure", "expressroute-circuit", "azure.expressroute-circuit"],
    ["azure", "virtual-network-gateway", "azure.virtual-network-gateway"],
    ["aws", "direct-connect", "aws.direct-connect"],
    ["gcp", "cloud-interconnect", "gcp.cloud-interconnect"],
    ["gcp", "cloud-router", "gcp.cloud-router"],
    ["aws", "cognito", "aws.cognito"],
    ["gcp", "data-catalog", "gcp.data-catalog"],
  ])("%s %s exists as %s", async (provider, query, id) => {
    expect(await ids(provider, query)).toContain(id);
  });

  it("the prompts name these ids", () => {
    const net = agentBody("network-topology");
    for (const id of ["azure.expressroute-circuit", "azure.virtual-network-gateway", "aws.direct-connect", "gcp.cloud-interconnect", "gcp.cloud-router"]) expect(net).toContain(id);
  });

  it.each([
    ["azure", "entra-id", /^azure\.entra-id$/],
    ["azure", "entra-id-tenant", /./],
    ["aws", "scp", /./],
    ["aws", "service-control", /./],
    ["gcp", "organization-policy", /./],
    ["azure", "power-bi", /^azure\.power-bi$/],
    ["gcp", "vpc-service-controls", /./],
    ["gcp", "backup", /./],
    ["gcp", "backup-and-dr", /./],
    ["azure", "siem", /./],
    ["aws", "siem", /./],
    ["gcp", "siem", /./],
  ])("known icon gap holds: %s '%s' has no matching icon", async (provider, query, pattern) => {
    const found = await ids(provider, query);
    expect(found.filter((i) => pattern.test(i)), `${provider} ${query}`).toEqual([]);
  });
  it("Power BI exists only as Embedded", async () => {
    expect((await ids("azure", "power-bi")).sort()).toEqual(["azure.power-bi-embedded"]);
  });
});
