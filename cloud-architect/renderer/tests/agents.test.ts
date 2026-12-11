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

  it.each(Object.keys(SPECIALISTS))("%s has Read, Write and Bash only", (name) => {
    expect(toolsOf(load(name)).sort()).toEqual(["Bash", "Read", "Write"]);
  });

  it("composer has Bash, Read and Write", () => {
    expect(toolsOf(load("composer")).sort()).toEqual(["Bash", "Read", "Write"]);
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
  knownNodes: { id: string; label: string }[];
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
    for (const k of skeleton.knownNodes) expect(Object.keys(k).sort()).toEqual(["id", "label"]);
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
