import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

const here = dirname(fileURLToPath(import.meta.url));
const agentsDir = join(here, "..", "..", "agents");

const FRAGMENT_KEYS = ["nodes", "groups", "edges", "assumptions", "risks", "openQuestions", "securityNotes", "costNotes"];
const FALLBACK = "${CLAUDE_PLUGIN_ROOT}/renderer/bin/cloud-architect.mjs";

const SPECIALISTS: Record<string, { prefix: string; skeleton: boolean }> = {
  "network-topology": { prefix: "net-", skeleton: true },
  "identity-security": { prefix: "sec-", skeleton: true },
  "compute-data": { prefix: "app-", skeleton: true },
  "ops-cost-review": { prefix: "ops-", skeleton: false },
};
const ALL = [...Object.keys(SPECIALISTS), "composer"];

interface Agent {
  front: Record<string, string>;
  body: string;
}
function load(name: string): Agent {
  const text = readFileSync(join(agentsDir, `${name}.md`), "utf8");
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) throw new Error(`${name}.md has no frontmatter`);
  const front: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) throw new Error(`${name}.md frontmatter line is not "key: value": ${line}`);
    front[kv[1]] = kv[2].replace(/^"(.*)"$/, "$1").trim();
  }
  return { front, body: m[2] };
}
const toolsOf = (a: Agent) => a.front.tools.split(",").map((t) => t.trim());

/** The contents of every ```json fence (not ```json skeleton or ```json report). */
const jsonBlocks = (a: Agent): string[] => [...a.body.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
const skeletonBlock = (a: Agent): string | undefined => a.body.match(/```json skeleton\r?\n([\s\S]*?)```/)?.[1];

describe("agent files", () => {
  it.each(ALL)("%s has frontmatter with matching name, description, model and tools", (name) => {
    const a = load(name);
    expect(a.front.name).toBe(name);
    expect(a.front.description.length).toBeGreaterThan(40);
    expect(a.front.description).toMatch(/use (this agent )?when/i);
    expect(a.front.model).toBe("sonnet");
    expect(toolsOf(a).length).toBeGreaterThan(0);
  });

  it.each(Object.keys(SPECIALISTS))("%s has Read, Write, Edit and Bash only", (name) => {
    expect(toolsOf(load(name)).sort()).toEqual(["Bash", "Edit", "Read", "Write"]);
  });

  it("composer has Bash, Read, Write and Edit", () => {
    expect(toolsOf(load("composer")).sort()).toEqual(["Bash", "Edit", "Read", "Write"]);
  });

  it.each(ALL)("%s takes the launcher path from its input, with the plugin-root path only as a fallback", (name) => {
    const { body } = load(name);
    expect(body).toContain('node "<launcher>"');
    expect(body).toMatch(/`launcher`: the absolute path/);
    expect(body).toContain(FALLBACK);
    expect(body).not.toContain(`node "${FALLBACK}"`);
  });

  it.each(ALL)("%s tells the agent to pass a 10 minute timeout on the first launcher call and never to wait", (name) => {
    const { body } = load(name);
    expect(body).toContain("timeout: 600000");
    expect(body).not.toMatch(/wait for it/i);
  });

  it.each(Object.keys(SPECIALISTS))("%s names all eight fragment keys, writes raw JSON with Write and runs check-fragment", (name) => {
    const { body } = load(name);
    for (const key of FRAGMENT_KEYS) expect(body, key).toContain(key);
    expect(body).toContain("list-icons");
    expect(body).toContain("check-fragment");
    expect(body).toMatch(/Return ONLY/i);
    expect(body).toContain("Write tool");
    expect(body).toContain("raw JSON only: no markdown code fence, no comments, no trailing commas");
    expect(body).not.toContain("<<'JSON'");
    expect(body).not.toContain("cat >");
  });

  it.each(["network-topology", "identity-security", "compute-data"])("%s has the icon-honesty policy and the empty-result guidance", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/no official icon: /);
    expect(body).toContain("--provider generic");
    expect(body).toContain("--provider onprem");
    expect(body).toMatch(/Never use another vendor product's icon/);
    expect(body).toMatch(/Empty output means no match/);
    expect(body).toMatch(/ONE distinctive word/);
    expect(body).toMatch(/skeleton lacks a group for/);
    expect(body).not.toMatch(/same-vendor|closest available/);
  });

  it("only network-topology creates the user and internet nodes", () => {
    for (const name of ["identity-security", "compute-data"]) expect(load(name).body).toMatch(/Only network-topology creates the user and internet nodes/);
    expect(load("network-topology").body).toContain("which only you create");
  });

  it.each(["network-topology", "identity-security", "compute-data"])("%s promises to create its known nodes and passes --prefix to check-fragment", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/Create what `knownNodes` promises/);
    expect(body).toContain(`--prefix ${SPECIALISTS[name].prefix}`);
    expect(body).toMatch(/exactly that ID|exactly this ID/);
  });

  it("ops-cost-review knows a wiring pass follows and so does not report missing cross-area edges", () => {
    expect(load("ops-cost-review").body).toMatch(/do NOT report missing edges between areas as defects/);
    expect(load("ops-cost-review").body).toMatch(/use case has no component/);
  });

  it("composer handles a use case that needs a missing node: problem, unservedUseCases, risk, and still wires", () => {
    const { body } = load("composer");
    expect(body).toMatch(/do NOT add that node/);
    expect(body).toContain("no component serves use case X (needs Y)");
    expect(body).toContain("unservedUseCases");
    expect(body).toMatch(/still wire everything that does exist/);
  });

  it("composer drives merge, the wiring pass and reports problems as {agent, problem, fix}", () => {
    const { body } = load("composer");
    expect(body).toContain("merge");
    expect(body).toContain("Phase 2: wiring pass");
    expect(body).toContain("wiring.json");
    expect(body).toMatch(/BEFORE wiring/);
    expect(body).toMatch(/Every `unknown-icon` warning is a problem entry/);
    for (const k of ["agent", "problem", "fix"]) expect(body).toContain(`"${k}"`);
  });

  it("ops-cost-review never adds components", () => {
    const { body } = load("ops-cost-review");
    expect(body).toMatch(/You never add components/);
  });
});

// ---------------------------------------------------------------------------
// The worked examples must stay valid against the real schema, the checker and the merge rules.

interface Skeleton {
  groups: { id: string; label: string; provider: string; kind: string; children: string[] }[];
  knownNodes: { id: string; label: string; group?: string }[];
}
type Fragment = Record<string, unknown[]>;
interface Example {
  agent: string;
  fragment: Fragment;
}
const examples: Example[] = Object.keys(SPECIALISTS).flatMap((agent) =>
  jsonBlocks(load(agent)).map((b) => ({ agent, fragment: JSON.parse(b) as Fragment })),
);
const wiring = JSON.parse(jsonBlocks(load("composer"))[0]) as Fragment;
const skeletonText = skeletonBlock(load("network-topology"))!;
const skeleton = JSON.parse(skeletonText) as Skeleton;

let base: string;
let cache: string;
let n = 0;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ca agents Größe "));
  cache = join(base, "icon cache");
  const icons = examples.flatMap((e) => (e.fragment.nodes as { icon: string }[]).map((x) => x.icon));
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
async function mergeAll(fragments: unknown[]) {
  const meta = writeJson("meta.json", { title: "Example", summary: "Example.", requirements: ["R"], useCases: ["U"] });
  const out = join(base, `${n++} out`, "diagram.json");
  const c = capture();
  const code = await main(["merge", "--out", out, "--meta", meta, ...fragments.map((f, i) => writeJson(`f${i}.json`, f)), "--cache-dir", cache]);
  return { code, out, text: c.out + c.err };
}
async function checkWithSkeleton(fragment: unknown, prefix?: string) {
  const c = capture();
  const code = await main([
    "check-fragment", writeJson("fragment.json", fragment), "--skeleton", writeJson("skeleton.json", skeleton),
    ...(prefix ? ["--prefix", prefix] : []), "--cache-dir", cache,
  ]);
  return { code, text: c.out + c.err };
}

describe("worked examples in the prompts", () => {
  it("every specialist has at least one json example", () => {
    for (const agent of Object.keys(SPECIALISTS)) expect(examples.filter((e) => e.agent === agent).length, agent).toBeGreaterThan(0);
  });

  it.each(examples.map((e, i) => [`${e.agent} #${i}`, e] as const))("%s has exactly the eight keys, all arrays", (_label, e) => {
    expect(Object.keys(e.fragment).sort()).toEqual([...FRAGMENT_KEYS].sort());
    for (const key of FRAGMENT_KEYS) expect(Array.isArray(e.fragment[key]), key).toBe(true);
  });

  it.each(examples.map((e, i) => [`${e.agent} #${i}`, e] as const))("%s passes check-fragment against the skeleton example with its own --prefix", async (_label, e) => {
    const r = await checkWithSkeleton(e.fragment, e.agent === "ops-cost-review" ? undefined : SPECIALISTS[e.agent].prefix);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/^error/m);
  });

  it.each(examples.map((e, i) => [`${e.agent} #${i}`, e] as const))("%s uses its id prefix and a note on every node", (_label, e) => {
    const { prefix } = SPECIALISTS[e.agent];
    for (const x of [...e.fragment.nodes, ...e.fragment.edges] as { id: string }[]) {
      expect(x.id.startsWith(prefix), `${x.id} should start with ${prefix}`).toBe(true);
    }
    for (const x of e.fragment.nodes as { id: string; note?: string }[]) expect(x.note?.length, `${x.id} note`).toBeGreaterThan(10);
  });

  it("agents other than network-topology define no groups beyond the skeleton and never create people or internet nodes", () => {
    const skeletonIds = new Set(skeleton.groups.map((g) => g.id));
    for (const e of examples.filter((x) => x.agent !== "network-topology")) {
      for (const g of e.fragment.groups as { id: string }[]) expect(skeletonIds.has(g.id), `${e.agent}: ${g.id}`).toBe(true);
      for (const x of e.fragment.nodes as { id: string; icon: string }[]) expect(["generic.user", "generic.internet"]).not.toContain(x.icon);
    }
  });

  it("all examples plus the wiring example merge into one valid diagram that honours the skeleton", async () => {
    const r = await mergeAll([...examples.map((e) => e.fragment), wiring]);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/warning/);
    const d = JSON.parse(readFileSync(r.out, "utf8")) as {
      nodes: { id: string }[];
      groups: { id: string; label: string; kind: string; provider: string; children: string[] }[];
      edges: { id: string; from: string; to: string }[];
    };
    const ids = [...d.nodes, ...d.groups, ...d.edges].map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    // every skeleton group is present, unchanged, and keeps its nesting
    for (const sg of skeleton.groups) {
      const g = d.groups.find((x) => x.id === sg.id);
      expect(g, sg.id).toBeDefined();
      expect([g!.label, g!.kind, g!.provider]).toEqual([sg.label, sg.kind, sg.provider]);
      for (const c of sg.children) expect(g!.children, `${sg.id} keeps ${c}`).toContain(c);
    }
    // the shared subscription got children from several agents
    const sub = d.groups.find((g) => g.id === "sub-app")!;
    expect(sub.children).toEqual(expect.arrayContaining(["vnet-app", "sec-managed-identity", "sec-key-vault", "app-sql"]));
    // every promised known node exists
    const nodeIds = new Set(d.nodes.map((x) => x.id));
    for (const k of skeleton.knownNodes) expect(nodeIds.has(k.id), `known node ${k.id}`).toBe(true);
    // every edge ends at an existing node
    for (const e of d.edges) expect([nodeIds.has(e.from), nodeIds.has(e.to)], e.id).toEqual([true, true]);
  });

  it("the unserved-use-case wiring example (and the report example) are valid and consistent", async () => {
    const m = load("composer").body.match(/```json unserved\r?\n([\s\S]*?)```/);
    expect(m).not.toBeNull();
    const unserved = JSON.parse(m![1]) as Fragment;
    expect(unserved.nodes).toEqual([]);
    expect(unserved.groups).toEqual([]);
    expect((unserved.risks as string[]).join(" ")).toMatch(/not fully connected/);
    const r = await mergeAll([...examples.map((e) => e.fragment), unserved]);
    expect(r.code, r.text).toBe(0);
    const report = JSON.parse(load("composer").body.match(/```json report\r?\n([\s\S]*?)```/)![1]);
    expect(Object.keys(report).sort()).toEqual(["counts", "diagram", "notes", "problems", "status", "unservedUseCases", "warnings"]);
    expect(["ok", "needs-fixes", "failed"]).toContain(report.status);
    expect(report.status).toBe("needs-fixes");
    expect(Object.keys(report.counts).sort()).toEqual(["afterWiring", "beforeWiring"]);
    // every unserved use case has a matching problem for the owning specialist
    for (const u of report.unservedUseCases as { useCase: string }[]) {
      expect(report.problems.some((p: { problem: string }) => p.problem.includes(u.useCase)), u.useCase).toBe(true);
    }
    expect(Array.isArray(report.unservedUseCases)).toBe(true);
    expect(Object.keys(report.unservedUseCases[0]).sort()).toEqual(["missing", "useCase"]);
    for (const p of report.problems) expect(Object.keys(p).sort()).toEqual(["agent", "fix", "problem"]);
  });

  it("the wiring example has only edges (plus notes), prefixed wire-, and nothing else", () => {
    expect(wiring.nodes).toEqual([]);
    expect(wiring.groups).toEqual([]);
    expect(wiring.edges.length).toBeGreaterThan(0);
    for (const e of wiring.edges as { id: string; label?: string }[]) {
      expect(e.id.startsWith("wire-")).toBe(true);
      expect(e.label?.length).toBeGreaterThan(2);
    }
  });
});

describe("skeleton contract", () => {
  it("the skeleton example parses, has the documented shape and is identical in every specialist prompt", () => {
    expect(skeleton.groups.length).toBeGreaterThan(2);
    for (const g of skeleton.groups) expect(Object.keys(g).sort()).toEqual(["children", "id", "kind", "label", "provider"]);
    const ids = new Set(skeleton.groups.map((g) => g.id));
    for (const g of skeleton.groups) for (const c of g.children) expect(ids.has(c), `${g.id} child ${c}`).toBe(true);
    for (const k of skeleton.knownNodes) expect(Object.keys(k).sort()).toEqual(k.group === undefined ? ["id", "label"] : ["group", "id", "label"]);
    for (const k of skeleton.knownNodes) if (k.group !== undefined) expect(ids.has(k.group), `${k.id} group hint ${k.group}`).toBe(true);
    expect(skeleton.knownNodes.filter((k) => k.group !== undefined).length, "hints are shown in the example").toBeGreaterThanOrEqual(2);
    for (const name of ["identity-security", "compute-data"]) expect(skeletonBlock(load(name))).toBe(skeletonText);
  });

  it("every specialist documents the contract: lead writes it, copy verbatim, no inventing", () => {
    for (const name of ["network-topology", "identity-security", "compute-data"]) {
      const { body } = load(name);
      expect(body).toMatch(/The lead writes the skeleton file before any specialist starts/);
      expect(body).toMatch(/Copy, never invent/);
      expect(body).toContain("`knownNodes`");
    }
    expect(load("network-topology").body).not.toMatch(/network-topology specialist writes these groups/);
  });
});

// ---------------------------------------------------------------------------
// Wording gaps found by the first live run: every new rule phrase is present in the right files.

const THREE = ["network-topology", "identity-security", "compute-data"];
const REFERENCE = readFileSync(join(here, "..", "..", "skills", "architect", "reference.md"), "utf8");
/** The icon-honesty bullet of rule 1 (from its bold title to the end of the line). */
const honestyBullet = (name: string): string => load(name).body.match(/^ {3}- \*\*Icon honesty[^\n]*$/m)?.[0] ?? "";

describe("prompt wording: soft node budget", () => {
  it.each(THREE)("%s has a soft budget (12, up to 16, never more than 18), coverage first, and reports its node count", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/\*\*Budget \(soft\)\.\*\* Aim for about 12 nodes in your fragment, up to 16 when the use cases need them, never more than 18/);
    expect(body).toMatch(/Covering every use-case path and every requirement beats the count/);
    expect(body).toMatch(/use-case paths, DR counterparts, security, then monitoring and backup, then nice-to-have components/);
    expect(body).toMatch(/what you designed and its node count/);
    expect(body).toMatch(/within the soft budget of rule 6/);
    expect(body).not.toMatch(/At most about 12 nodes/);
  });

  it("reference.md states the budget and that ops-cost-review adds no nodes", () => {
    expect(REFERENCE).toMatch(/About 12 nodes per specialist, up to 16 when the use cases need them, never more than 18/);
    expect(REFERENCE).toMatch(/states its node count in its final 3-line summary/);
    expect(REFERENCE).toMatch(/`ops-cost-review` adds no nodes/);
  });
});

describe("prompt wording: global services, membership, placement, ownership, DR", () => {
  it.each(["network-topology", "identity-security"])("%s leaves global and edge services ungrouped", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/belong to no subscription, account or VPC: leave them ungrouped at top level \(no group, no `openQuestions` entry\) unless the skeleton places them/);
  });
  it("network-topology lists its global services, identity-security its policy and identity ones", () => {
    expect(load("network-topology").body).toMatch(/Front Door, WAF policy, DDoS plan, CloudFront, Route 53, WAF, Shield, global DNS or CDN, SaaS, the internet, users/);
    expect(load("identity-security").body).toMatch(/WAF policy, DDoS plan, Azure Policy, organization policies, identity providers/);
  });
  it("reference.md has the global-services rule", () => {
    expect(REFERENCE).toMatch(/## Conventions shared by the specialists/);
    expect(REFERENCE).toMatch(/Global and edge services\*\* \(Front Door, WAF policy, DDoS plan, Azure Policy, CloudFront, Route 53, WAF, Shield, global DNS or CDN, SaaS, the internet, users\) belong to no subscription, account or VPC/);
  });

  it.each(THREE)("%s places promised nodes by the group hint and lists only its own nodes as children", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/\*\*Place promised nodes\.\*\* Put each promised node in its `group` hint; without a hint, in the skeleton group that matches its purpose \(the account, subscription or VPC where that component runs\); global services .* stay ungrouped/);
    expect(body).toContain("known-node-group-mismatch <id>");
    expect(body).toMatch(/\*\*Group membership\.\*\* List ONLY your own nodes as children of a group \(copy the skeleton group verbatim and add your own node ids to its `children`; `merge` unions the children from all fragments\)/);
    expect(body).toMatch(/an edge may point to another agent's known node without listing it as a child/);
    expect(body).toContain('`{ "id", "label", "group"? }`');
  });

  it.each(THREE)("%s names the ownership of CI/CD, SIEM, key management, CIAM and the DR counterpart", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/CI\/CD pipelines, source repositories, infrastructure-as-code deployment, analyst and case-management consoles/);
    expect(body).toMatch(/consent or KYC verification services/);
    expect(body).toMatch(/central SIEM and SOC tooling, key management,? and customer identity \(CIAM\)/);
    expect(body).toMatch(/ONE minimal DR counterpart for your critical components/);
    expect(body).toMatch(/placed in the DR group of the skeleton/);
  });
  it("each specialist names ITS own DR counterpart and compute-data its CI/CD pipeline node", () => {
    expect(load("network-topology").body).toMatch(/a DR ingress or hub gateway and the hybrid link to it/);
    expect(load("identity-security").body).toMatch(/a replicated key vault or a multi-region KMS key/);
    expect(load("compute-data").body).toMatch(/standby compute and a data replica/);
    const cd = load("compute-data").body;
    expect(cd).toMatch(/explicitly yours when the requirements call for them \(`app-` prefix\): CI\/CD pipelines/);
    expect(cd).toMatch(/pipeline node \(CodePipeline, Azure DevOps or GitHub Actions; a neutral `generic\.service`/);
    expect(cd).toMatch(/dashed deploy edges/);
    expect(load("identity-security").body).toMatch(/explicitly yours when the requirements call for them: central SIEM and SOC tooling, key management, and customer identity \(CIAM\)/);
  });
  it("reference.md documents the ownership and DR conventions", () => {
    expect(REFERENCE).toMatch(/\*\*Elements nobody would own otherwise\.\*\* compute-data \(`app-`\): CI\/CD pipelines/);
    expect(REFERENCE).toMatch(/identity-security \(`sec-`\): central SIEM and SOC tooling, key management, customer identity \(CIAM\)/);
    expect(REFERENCE).toMatch(/EACH specialist adds ONE minimal DR counterpart for its own critical components, placed in the DR group of the skeleton/);
    expect(REFERENCE).toMatch(/\*\*Group membership\.\*\* A specialist lists ONLY its own nodes as children of a group/);
  });

  it("network-topology has the hybrid link icon line with real ids", () => {
    const { body } = load("network-topology");
    expect(body).toMatch(/`azure\.expressroute-circuit` for the circuit and `azure\.virtual-network-gateway` for the gateway/);
    expect(body).toMatch(/never label a gateway "ExpressRoute"/);
    expect(body).toContain("`aws.direct-connect`");
    expect(body).toContain("`gcp.cloud-interconnect`");
    expect(body).toContain("`gcp.cloud-router`");
    expect(REFERENCE).toMatch(/\*\*Hybrid link icons\.\*\* Azure ExpressRoute: `azure\.expressroute-circuit`/);
  });
});

describe("prompt wording: icon honesty formats (one rule, three specialists, ops and reference.md)", () => {
  it.each(THREE)("%s carries the four formats", (name) => {
    const b = honestyBullet(name);
    expect(b.length, "bullet found").toBeGreaterThan(500);
    expect(b).toMatch(/\(a\) The exact icon of the SAME service or product, even if the catalog name differs slightly .*aws\.cognito.*: no assumption/);
    expect(b).toMatch(/\(b\) A catalog-native on-prem or generic shape that fits \(`onprem\.server` for a mainframe, `onprem\.firewall` for a datacenter firewall, `generic\.user`, `generic\.internet`\): no assumption/);
    expect(b).toMatch(/\(c\) An icon of the same product family but a different service .*allowed ONLY with the assumption `approximate icon: <service> shown with <icon label>` and a one-sentence `note`/);
    expect(b).toMatch(/\(d\) Nothing fits: .*`generic\.security` for SIEM and security tools, `generic\.queue` for streaming/);
    expect(b).toMatch(/DRAW the node anyway \(never omit a component because it lacks an icon\)/);
    expect(b).toMatch(/add EXACTLY `no official icon: <service name>` \(lowercase, this prefix\) to `assumptions`/);
    expect(b).toMatch(/Never use another vendor product's icon/);
  });
  it("the honesty bullet is identical in the three specialists", () => {
    expect(honestyBullet("identity-security")).toBe(honestyBullet("network-topology"));
    expect(honestyBullet("compute-data")).toBe(honestyBullet("network-topology"));
  });
  it("reference.md defines the formats once and lists known icon gaps", () => {
    expect(REFERENCE).toMatch(/## Icon honesty/);
    expect(REFERENCE).toMatch(/Take the first format that fits/);
    for (const k of ["Exact icon of the same service or product", "Catalog-native on-prem or generic shape", "Icon of the same product family", "Nothing fits"]) expect(REFERENCE).toContain(k);
    expect(REFERENCE).toContain("`approximate icon: <service> shown with <icon label>`");
    expect(REFERENCE).toContain("EXACTLY `no official icon: <service name>`");
    expect(REFERENCE).toMatch(/### Known icon gaps/);
    for (const k of ["Microsoft Entra ID tenant", "service control policies (SCP)", "GCP organization policy", "Power BI (only Power BI Embedded)", "VPC Service Controls", "Backup and DR", "central SIEM"]) expect(REFERENCE).toContain(k);
    expect(REFERENCE).toMatch(/Data Catalog is NOT a gap/);
  });
  it("ops-cost-review matches both prefixes case-insensitively, summarises only above three, may run list-icons --labels", () => {
    const { body } = load("ops-cost-review");
    expect(body).toMatch(/starts with `no official icon:` or `approximate icon:` \(match the prefix case-insensitively\)/);
    expect(body).toMatch(/ONLY when MORE than three components lack an exact icon/);
    expect(body).toMatch(/read-only `list-icons --labels`/);
    expect(body).not.toMatch(/you do not run `list-icons`/);
  });
});

describe("prompt wording: edge ownership and duplicates", () => {
  it.each(THREE)("%s: the owner of the source node draws the edge", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/\*\*Edge ownership\.\*\* The owner of the SOURCE \(initiating\) node draws the edge; the owner of the target never draws it again/);
    expect(body).toContain("`duplicate-edge-endpoints`");
    // the arrow-direction sentence stays intact
    expect(body).toMatch(/\*\*Arrow direction\.\*\* The arrow points from the party that initiates/);
  });
  it("composer fixes a duplicate edge mechanically by keeping the source owner's edge and says so in notes", () => {
    const { body } = load("composer");
    expect(body).toContain("warning duplicate-edge-endpoints <from> -> <to>: <id1>, <id2>");
    expect(body).toMatch(/keep the edge of the owner of the SOURCE node/);
    expect(body).toMatch(/\.fixed\.json/);
    expect(body).toMatch(/say so in `notes`/);
    expect(body).toMatch(/two trivial problems/);
    expect(body).toMatch(/exit code 0 with a `duplicate-edge-endpoints` warning also goes on to step 5/i);
  });
});

describe("prompt wording: ops-cost-review contract", () => {
  const ops = () => load("ops-cost-review").body;
  it("takes an optional SKELETON", () => {
    expect(ops()).toMatch(/^- `SKELETON` \(optional\)/m);
  });
  it("writes client-ready statements", () => {
    expect(ops()).toMatch(/no "please confirm", no meta commentary, and no mention of fragments, agents or this review inside `risks` and `openQuestions`/);
  });
  it("starts a risk that needs a component with `Needs <agent>:` and the worked example does so", () => {
    expect(ops()).toMatch(/the risk text must START with `Needs <agent>:` naming the owner \(`network-topology`, `identity-security` or `compute-data`/);
    const example = JSON.parse(jsonBlocks(load("ops-cost-review"))[0]) as { risks: string[] };
    expect(example.risks.some((r) => /^Needs (network-topology|identity-security|compute-data): /.test(r))).toBe(true);
    expect(ops()).toMatch(/A gap that needs two owners becomes two separate risks/);
  });
  it("has the priority order when over the caps", () => {
    expect(ops()).toMatch(/DR and recovery-objective gaps, uncovered use cases and requirements, security and compliance, then cost/);
    expect(ops()).toMatch(/merge duplicates/);
  });
  it("is told it adds no components, so the node budget does not apply", () => {
    expect(ops()).toMatch(/You never add components/);
  });
});

describe("prompt wording: composer clarifications", () => {
  const body = () => load("composer").body;
  it("defines an unserved use case (partial coverage counts) and reports non-use-case requirements in problems only", () => {
    expect(body()).toMatch(/\*\*Unserved use case\.\*\* A use case whose path lacks a component that performs a named core step or capability \(for example verification, consent or DR failover\) is unserved, even if some of its components exist: partial coverage counts/);
    expect(body()).toMatch(/Requirements that are not use cases \(CI\/CD, SIEM, DR as a standalone requirement\) are reported in `problems` only, never in `unservedUseCases`/);
  });
  it("maps who owns a missing component and splits multi-owner problems", () => {
    expect(body()).toMatch(/\*\*Who owns a missing component\.\*\*/);
    expect(body()).toMatch(/CI\/CD pipelines, source repositories, infrastructure-as-code deployment, analyst and case-management consoles, consent or KYC verification services/);
    expect(body()).toMatch(/central SIEM and SOC tooling, customer identity \(CIAM\)/);
    expect(body()).toMatch(/standby compute and data replicas/);
    expect(body()).toMatch(/one `problems` entry per owner/);
    expect(body()).toMatch(/starts with `Needs <agent>:`/);
  });
  it("leaves reviewer text as written", () => {
    expect(body()).toMatch(/Never edit or shorten the `risks` and `openQuestions` of ops-cost-review/);
  });
  it("uses inspect instead of reading the whole diagram", () => {
    expect(body()).toContain('node "<launcher>" inspect "<OUTPUT>"');
    expect(body()).toMatch(/instead of reading the whole file with Read/);
    expect(body()).toContain("--max-edges <n>");
  });
});

describe("prompt wording: batch A (budget override, wiring hints, ownership, revision, tools, composer)", () => {
  it.each(THREE)("%s: a Fix needed block overrides the node budget and never deletes nodes", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/\*\*A `Fix needed:` block overrides the budget:\*\*/);
    expect(body).toMatch(/NEVER delete existing nodes to make room/);
    expect(body).toContain("Node budget exceeded to cover: <what>");
    expect(body).toContain("`node-budget <count>`");
    expect(body).toContain("Omitted for budget: <component>");
    expect(body).toMatch(/use-case paths, DR counterparts, security, then monitoring and backup, then nice-to-have/);
  });
  it.each(THREE)("%s: links to another specialist's new nodes become Wiring: assumptions", (name) => {
    const { body } = load(name);
    expect(body).toContain("`Wiring: <your node id> -> <component> (<purpose>)`");
    expect(body).toMatch(/do NOT draw the edge/);
  });
  it.each(THREE)("%s: revision exceptions (hint moves, assumption format, DR counterpart) and Edit on OUTPUT", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/skeleton `group` hints changed, nodes may be moved to their hinted group/);
    expect(body).toMatch(/`No official icon:` becomes `no official icon:`/);
    expect(body).toMatch(/ONE minimal counterpart per critical component/);
    expect(body).toMatch(/Edit on `OUTPUT`, or rewrite it with Write/);
  });
  it.each(ALL)("%s: no helper scripts, single plain launcher calls, no globs", (name) => {
    const { body } = load(name);
    expect(body).toMatch(/never write helper scripts \(no `node -e`, python or shell loops/);
    expect(body).toMatch(/single plain commands with the launcher path in quotes/);
    expect(body).toMatch(/globs or wildcards/);
  });
  it("ownership gaps: monitoring and backup are compute-data, security logging is identity-security", () => {
    for (const name of [...THREE, "ops-cost-review", "composer"]) {
      const { body } = load(name);
      expect(body, name).toMatch(/workload monitoring and alerting|monitoring and alerts for the workload/);
      expect(body, name).toMatch(/backup and restore|backup of its data/);
      expect(body, name).toMatch(/security logging/i);
    }
    expect(load("network-topology").body).toMatch(/Network flow logs are optional for you/);
  });
  it("ops-cost-review: re-review rewrites freely, Summary only above three missing icons", () => {
    const { body } = load("ops-cost-review");
    expect(body).toMatch(/A re-review without a `Fix needed:` marker/);
    expect(body).toMatch(/rewrite `OUTPUT` freely from them, dropping findings that are resolved/);
    expect(body).toMatch(/`Summary:` sentence/);
  });
  it("composer: Wiring hints, regenerated meta and wiring, title guard, scope and overlap rules, duplicate exception", () => {
    const { body } = load("composer");
    expect(body).toContain("`Wiring: <node id> -> <component> (<purpose>)`");
    expect(body).toMatch(/regenerate `meta.json` AND `wiring.json` from the CURRENT fragments/);
    expect(body).toMatch(/One extra `merge` is also allowed after you add wiring or unserved-use-case risks/);
    expect(body).toMatch(/Title guard/);
    expect(body).toMatch(/confirm that the title is the META title/);
    expect(body).toMatch(/payments-only DR does not make a DR use case unserved/);
    expect(body).toMatch(/ONE `problems` entry per owning agent plus the `unservedUseCases` entry/);
    expect(body).toMatch(/EXCEPT when a reviewer risk \(ops-cost-review\) already states the same gap/);
    expect(body).toMatch(/more specific label AND the same direction, keep that one instead and say so in `notes`/);
  });
  it("the compute-data worked example carries a Wiring: assumption in the documented form", () => {
    const example = jsonBlocks(load("compute-data"))[0];
    const asm = (JSON.parse(example).assumptions as string[]).filter((a) => a.startsWith("Wiring: "));
    expect(asm.length).toBeGreaterThan(0);
    for (const a of asm) expect(a).toMatch(/^Wiring: [a-z0-9-]+ -> .+ \(.+\)$/);
  });
});

describe("worked examples obey the icon-honesty and arrow-direction formats", () => {
  const nodesOf = (e: Example) => e.fragment.nodes as { id: string; label: string; icon: string }[];
  const STORE = /bigquery|bucket|simple-storage|cloud-storage|storage-account|database|sql|rds|dynamodb|redis|key-vault|key-management|secret|queue|pubsub|cosmos|cache/;
  const INITIATOR = /^(reads|queries|sql queries|calls|connects|pulls|fetches|signs? in)\b/i;

  it("a neutral generic shape (other than user and internet) always has its 'no official icon:' assumption", () => {
    for (const e of examples) {
      for (const x of nodesOf(e).filter((n) => n.icon.startsWith("generic.") && !["generic.user", "generic.internet"].includes(n.icon))) {
        const text = (e.fragment.assumptions as string[]).join("\n").toLowerCase();
        expect(text, `${e.agent}: ${x.id}`).toContain("no official icon: " + x.label.toLowerCase());
      }
    }
  });
  it("every approximate-icon assumption has the exact format", () => {
    for (const e of examples) for (const a of e.fragment.assumptions as string[]) {
      if (/^approximate icon/i.test(a)) expect(a).toMatch(/^approximate icon: .+ shown with .+/);
      if (/^no official icon/i.test(a)) expect(a).toMatch(/^no official icon: .+/);
    }
  });
  it("no edge in the examples starts at a data or key store with an initiator-style label", () => {
    for (const e of examples) {
      const icon = new Map(nodesOf(e).map((n) => [n.id, n.icon]));
      for (const ed of e.fragment.edges as { id: string; from: string; label: string }[]) {
        if (INITIATOR.test(ed.label)) expect(STORE.test(icon.get(ed.from) ?? ""), `${ed.id}`).toBe(false);
      }
    }
  });
  it("the examples create every group-hinted promised node in (or below) its hinted group, with no mismatch warning", async () => {
    for (const k of skeleton.knownNodes as { id: string; group?: string }[]) {
      if (k.id.startsWith("net-") && k.group) expect(skeleton.groups.some((g) => g.id === k.group), k.id).toBe(true);
    }
    for (const e of examples) {
      const r = await checkWithSkeleton(e.fragment, e.agent === "ops-cost-review" ? undefined : SPECIALISTS[e.agent].prefix);
      expect(r.text, e.agent).not.toMatch(/known-node-group-mismatch/);
    }
  });
});
