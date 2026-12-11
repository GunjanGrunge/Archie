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
const LAUNCHER = 'node "${CLAUDE_PLUGIN_ROOT}/renderer/bin/cloud-architect.mjs"';

const SPECIALISTS: Record<string, { prefix: string; tools: string[] }> = {
  "network-topology": { prefix: "net-", tools: ["Bash", "Read"] },
  "identity-security": { prefix: "sec-", tools: ["Bash", "Read"] },
  "compute-data": { prefix: "app-", tools: ["Bash", "Read"] },
  "ops-cost-review": { prefix: "ops-", tools: ["Bash", "Read"] },
};
const ALL = [...Object.keys(SPECIALISTS), "composer"];

interface Agent {
  front: Record<string, string>;
  body: string;
  text: string;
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
  return { front, body: m[2], text };
}
const toolsOf = (a: Agent) => a.front.tools.split(",").map((t) => t.trim());

/** The contents of every ```json fence (not ```json skeleton). */
function jsonBlocks(a: Agent): string[] {
  return [...a.body.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
}

describe("agent files", () => {
  it.each(ALL)("%s has frontmatter with matching name, description, model and tools", (name) => {
    const a = load(name);
    expect(a.front.name).toBe(name);
    expect(a.front.description.length).toBeGreaterThan(40);
    expect(a.front.description).toMatch(/use (this agent )?when/i);
    expect(a.front.model).toBe("sonnet");
    expect(toolsOf(a).length).toBeGreaterThan(0);
  });

  it.each(Object.entries(SPECIALISTS))("%s has exactly the tools it needs", (name, { tools }) => {
    expect(toolsOf(load(name)).sort()).toEqual([...tools].sort());
  });

  it("composer has Bash, Read and Write", () => {
    expect(toolsOf(load("composer")).sort()).toEqual(["Bash", "Read", "Write"]);
  });

  it.each(ALL)("%s calls the launcher through CLAUDE_PLUGIN_ROOT", (name) => {
    expect(load(name).body).toContain(LAUNCHER);
  });

  it.each(Object.keys(SPECIALISTS))("%s names all eight fragment keys, list-icons and the final return rule", (name) => {
    const { body } = load(name);
    for (const key of FRAGMENT_KEYS) expect(body, key).toContain(key);
    expect(body).toContain("list-icons");
    expect(body).toMatch(/no official icon: /);
    expect(body).toMatch(/Return ONLY/i);
  });

  it("composer drives merge and reports problems as {agent, problem, fix}", () => {
    const { body } = load("composer");
    expect(body).toContain("merge");
    expect(body).toMatch(/"agent"/);
    expect(body).toMatch(/"problem"/);
    expect(body).toMatch(/"fix"/);
  });

  it("ops-cost-review never adds components", () => {
    const { body } = load("ops-cost-review");
    expect(body).toMatch(/never (add|delete)/i);
  });
});

// ---------------------------------------------------------------------------
// The worked examples must stay valid against the real schema and merge rules.

interface Example {
  agent: string;
  fragment: Record<string, unknown[]>;
}
const examples: Example[] = Object.keys(SPECIALISTS).flatMap((agent) =>
  jsonBlocks(load(agent)).map((b) => ({ agent, fragment: JSON.parse(b) as Record<string, unknown[]> })),
);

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

describe("worked examples in the specialist prompts", () => {
  it("every specialist has at least one json example", () => {
    for (const agent of Object.keys(SPECIALISTS)) expect(examples.filter((e) => e.agent === agent).length, agent).toBeGreaterThan(0);
  });

  it.each(examples.map((e, i) => [`${e.agent} #${i}`, e] as const))("%s has exactly the eight keys, all arrays", (_label, e) => {
    expect(Object.keys(e.fragment).sort()).toEqual([...FRAGMENT_KEYS].sort());
    for (const key of FRAGMENT_KEYS) expect(Array.isArray(e.fragment[key]), key).toBe(true);
  });

  it.each(examples.map((e, i) => [`${e.agent} #${i}`, e] as const))("%s uses its id prefix, notes on every node and has no stray text", (_label, e) => {
    const { prefix } = SPECIALISTS[e.agent];
    const kebab = /^[a-z0-9]+(-[a-z0-9]+)*$/;
    for (const x of [...e.fragment.nodes, ...e.fragment.edges] as { id: string; note?: string }[]) {
      expect(x.id, x.id).toMatch(kebab);
      expect(x.id.startsWith(prefix), `${x.id} should start with ${prefix}`).toBe(true);
    }
    for (const x of e.fragment.nodes as { id: string; note?: string }[]) expect(x.note?.length, `${x.id} note`).toBeGreaterThan(10);
    for (const g of e.fragment.groups as { id: string }[]) expect(g.id).toMatch(kebab);
  });

  it.each(examples.map((e, i) => [`${e.agent} #${i}`, e] as const))("%s merges and validates on its own", async (_label, e) => {
    const r = await mergeAll([e.fragment]);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/warning/);
    expect(existsSync(r.out)).toBe(true);
  });

  it("all examples together merge into one valid diagram (shared groups union their children)", async () => {
    const r = await mergeAll(examples.map((e) => e.fragment));
    expect(r.code, r.text).toBe(0);
    const d = JSON.parse(readFileSync(r.out, "utf8"));
    const ids = [...d.nodes, ...d.groups, ...d.edges].map((x: { id: string }) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    // the shared structural groups got children from more than one agent
    const prefixes = Object.values(SPECIALISTS).map((s) => s.prefix);
    const owners = (g: { children: string[] }) => new Set(g.children.map((c) => prefixes.find((p) => c.startsWith(p))).filter(Boolean));
    const sub = d.groups.find((g: { id: string }) => g.id === "sub-app");
    expect(owners(sub).size).toBeGreaterThanOrEqual(2);
    expect(sub.children).toContain("vnet-app"); // the network agent's nesting survives the other agents' groups
  });

  it("the skeleton example in network-topology is a list of well-formed groups", () => {
    const m = load("network-topology").body.match(/```json skeleton\r?\n([\s\S]*?)```/);
    expect(m).not.toBeNull();
    const skeleton = JSON.parse(m![1]) as { groups: { id: string; label: string; provider: string; kind: string; children: string[] }[] };
    expect(skeleton.groups.length).toBeGreaterThan(2);
    for (const g of skeleton.groups) {
      expect(Object.keys(g).sort()).toEqual(["children", "id", "kind", "label", "provider"]);
    }
    const ids = new Set(skeleton.groups.map((g) => g.id));
    // every example group that is not agent-owned must come from the skeleton
    const prefixes = Object.values(SPECIALISTS).map((s) => s.prefix);
    for (const e of examples) {
      for (const g of e.fragment.groups as { id: string }[]) {
        if (!prefixes.some((p) => g.id.startsWith(p))) expect(ids.has(g.id), `${g.id} is not in the skeleton example`).toBe(true);
      }
    }
  });
});
