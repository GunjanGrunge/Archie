import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(here, "..", "..");
const skillsDir = join(pluginDir, "skills");
const agentsDir = join(pluginDir, "agents");

const AGENTS = ["network-topology", "identity-security", "compute-data", "ops-cost-review", "composer"];

interface Doc {
  front: Record<string, string>;
  body: string;
}
function parse(path: string): Doc {
  const text = readFileSync(path, "utf8");
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) throw new Error(`${path} has no frontmatter`);
  const front: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) throw new Error(`frontmatter line is not "key: value": ${line}`);
    front[kv[1]] = kv[2].replace(/^"(.*)"$/, "$1").trim();
  }
  return { front, body: m[2] };
}
const skill = (name: string) => parse(join(skillsDir, name, "SKILL.md"));
const agent = (name: string) => parse(join(agentsDir, `${name}.md`));
/** The text under a `## <heading>` (up to the next `## `). */
function section(body: string, heading: string): string {
  const re = new RegExp(`^## ${heading}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m");
  const m = body.match(re);
  if (!m) throw new Error(`no section "${heading}"`);
  return m[1];
}

const architect = skill("architect");
const exporter = skill("export-diagram");
const referencePath = join(skillsDir, "architect", "reference.md");
const reference = existsSync(referencePath) ? readFileSync(referencePath, "utf8") : "";
const architectAll = architect.body + "\n" + reference;

describe("skill files", () => {
  it.each(["architect", "export-diagram"])("%s has frontmatter name (= folder) and a short third-person description", (name) => {
    const s = skill(name);
    expect(s.front.name).toBe(name);
    expect(s.front.description.length).toBeGreaterThan(60);
    expect(s.front.description.length).toBeLessThan(400);
    expect(s.front.description).not.toMatch(/\b(I|you)\b/i);
  });

  it.each(["architect", "export-diagram"])("%s stays concise", (name) => {
    const lines = readFileSync(join(skillsDir, name, "SKILL.md"), "utf8").split(/\r?\n/).length;
    expect(lines).toBeLessThan(260);
  });

  it("descriptions trigger on the right requests", () => {
    expect(architect.front.description).toMatch(/solution architecture|landing zone|cloud architecture/i);
    expect(architect.front.description).toMatch(/Azure/);
    expect(exporter.front.description).toMatch(/re-?export|convert|modify|edit/i);
    expect(exporter.front.description).toMatch(/PNG|PPT/i);
  });
});

describe("architect skill", () => {
  const t = architectAll;

  it("asks for confirmation before spawning anything", () => {
    expect(t).toMatch(/confirm/i);
    const confirm = architect.body.search(/explicit confirmation/i);
    const spawn = architect.body.search(/spawn[^\n]*network-topology|network-topology[^\n]*parallel/i);
    expect(confirm).toBeGreaterThan(-1);
    expect(spawn).toBeGreaterThan(confirm);
    expect(t).toMatch(/never spawn[^\n]*unconfirmed|before spawning/i);
  });

  it("names all five agents, the skeleton, warm-up, launcher, validate, render and diagrams/", () => {
    for (const a of AGENTS) expect(t, a).toContain(a);
    expect(t).toContain("skeleton.json");
    expect(t).toMatch(/warm[- ]up/i);
    expect(t).toContain("launcher");
    expect(t).toContain("validate");
    expect(t).toContain("render");
    expect(t).toContain("diagrams/");
    expect(t).toContain("unservedUseCases");
    expect(t).toContain("requirements.md");
  });

  it("spawns the three specialists in parallel in one message, then ops-cost-review, then composer", () => {
    expect(t).toMatch(/ONE message/);
    const i = (s: string) => architect.body.indexOf(s);
    const steps = architect.body;
    const p1 = steps.search(/in parallel/i);
    expect(p1).toBeGreaterThan(-1);
    expect(i("ops-cost-review")).toBeGreaterThan(i("compute-data"));
    expect(steps.lastIndexOf("composer")).toBeGreaterThan(i("ops-cost-review"));
  });

  it("caps fixes at two cycles and re-runs only the named agents", () => {
    expect(t).toMatch(/two fix cycles/i);
    expect(t).toMatch(/only the (named|owning) agents?/i);
    expect(t).toMatch(/needs-fixes/);
    expect(t).toMatch(/failed/);
  });

  it("handles exit codes of the warm-up and never writes outside diagrams/", () => {
    expect(t).toMatch(/exit (code )?3/);
    expect(t).toMatch(/Node 20/);
    expect(t).toMatch(/never write outside/i);
    expect(t).toMatch(/never hand-edit `diagram\.json`/i);
    expect(t).toMatch(/never invent icon/i);
    // no instruction names an absolute or parent path to write to
    expect(t).not.toMatch(/(write|save|create)[^\n.]*(\.\.\/|~\/|C:\\)/i);
  });

  it("uses the plugin-root variable for the launcher and the documented render command", () => {
    expect(t).toContain("${CLAUDE_PLUGIN_ROOT}/renderer/bin/cloud-architect.mjs");
    expect(t).toMatch(/render diagrams\/<slug>\/diagram\.json --formats <[^>]+> --out diagrams\/<slug>\//);
    expect(t).toMatch(/list-icons --provider azure --query zzz-warmup/);
    expect(t).toMatch(/timeout: ?600000/);
  });

  it("presents the honest limits and does not claim vendor endorsement", () => {
    expect(t).toMatch(/first draft/i);
    expect(t).toMatch(/design review/i);
    expect(t).toMatch(/no official icon/i);
    expect(t).toMatch(/not (affiliated|endorsed)|no vendor endorsement|never claim[^\n]*endorse/i);
  });

  describe("agent contract section", () => {
    const contract = section(architect.body, "Agent input contract");

    it("names every labelled field the agents document", () => {
      const fields = new Set<string>();
      for (const a of AGENTS) {
        for (const m of agent(a).body.matchAll(/^- `(OUTPUT|SKELETON|FRAGMENTS|META|launcher)`/gm)) fields.add(m[1]);
      }
      expect([...fields].sort()).toEqual(["FRAGMENTS", "META", "OUTPUT", "SKELETON", "launcher"]);
      for (const f of fields) expect(contract, f).toContain("`" + f + "`");
    });

    it("gives each agent the fields it documents", () => {
      for (const a of AGENTS) {
        const documented = [...agent(a).body.matchAll(/^- `(OUTPUT|SKELETON|FRAGMENTS|META|launcher)`/gm)].map((m) => m[1]);
        const line = contract.split(/\r?\n/).find((l) => l.includes("`" + a + "`"));
        expect(line, `contract line for ${a}`).toBeDefined();
        for (const f of documented) expect(line!, `${a} needs ${f}`).toContain(f);
      }
    });

    it("documents requirements, use cases and clouds for the specialists", () => {
      expect(contract).toMatch(/requirements/i);
      expect(contract).toMatch(/use cases/i);
      expect(contract).toMatch(/clouds?/i);
    });
  });

  it("names every key of the composer's return object", () => {
    const m = agent("composer").body.match(/```json report\r?\n([\s\S]*?)```/);
    expect(m).not.toBeNull();
    const report = JSON.parse(m![1]) as Record<string, unknown>;
    const keys = Object.keys(report);
    expect(keys.sort()).toEqual(["counts", "diagram", "notes", "problems", "status", "unservedUseCases", "warnings"]);
    for (const k of keys) expect(t, k).toContain("`" + k + "`");
    for (const s of ["ok", "needs-fixes", "failed"]) expect(t).toContain(s);
    for (const k of ["agent", "problem", "fix", "useCase", "missing"]) expect(t, k).toContain(k);
  });

  it("the skeleton example in the skill parses and has the documented shape", () => {
    const m = t.match(/```json skeleton\r?\n([\s\S]*?)```/);
    expect(m).not.toBeNull();
    const sk = JSON.parse(m![1]) as { groups: Record<string, unknown>[]; knownNodes: Record<string, unknown>[] };
    for (const g of sk.groups) expect(Object.keys(g).sort()).toEqual(["children", "id", "kind", "label", "provider"]);
    const ids = new Set(sk.groups.map((g) => g.id));
    for (const g of sk.groups) for (const c of g.children as string[]) expect(ids.has(c), c).toBe(true);
    for (const k of sk.knownNodes) expect(Object.keys(k).sort()).toEqual(["id", "label"]);
    const knownIds = sk.knownNodes.map((k) => k.id as string);
    expect(knownIds).toEqual(expect.arrayContaining(["net-users", "net-internet"]));
    for (const id of knownIds) expect(id).toMatch(/^(net|sec|app)-/);
    expect(sk.groups.length).toBeLessThan(12);
  });
});

describe("export-diagram skill", () => {
  const body = exporter.body;

  it("mentions diagram.json, the rolling backup, validate and render", () => {
    expect(body).toContain("diagram.json");
    expect(body).toContain("diagram.json.bak");
    expect(body).toContain("validate");
    expect(body).toContain("render");
    expect(body).toMatch(/diagrams\/\*\/diagram\.json/);
    expect(body).toMatch(/exact catalog (IDs|ids)/i);
    expect(body).toMatch(/list-icons[^\n]*--query/);
  });

  it("has a Default path section before a Large changes section, and agent names only under Large changes", () => {
    const order = [body.indexOf("## Default path"), body.indexOf("## Large changes")];
    expect(order[0]).toBeGreaterThan(-1);
    expect(order[1]).toBeGreaterThan(order[0]);
    const large = section(body, "Large changes");
    const rest = body.replace(large, "");
    for (const a of AGENTS) {
      expect(rest, `${a} outside Large changes`).not.toContain(a);
      expect(exporter.front.description).not.toContain(a);
    }
    expect(large).toContain("network-topology");
    expect(large).toMatch(/ask/i);
    const def = section(body, "Default path");
    expect(def).toMatch(/no agents/i);
    expect(def).toMatch(/Edit tool/);
    expect(def).toMatch(/added|removed|renamed/i);
  });
});

// ---------------------------------------------------------------------------
// Smoke test: the CLI pipeline the architect skill prescribes (merge, validate, render) on the
// worked examples from the agent files, in a temporary `diagrams/<slug>/` folder.

type Fragment = Record<string, unknown[]>;
const jsonBlocks = (name: string): string[] => [...agent(name).body.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
const specialistFragments = ["network-topology", "identity-security", "compute-data", "ops-cost-review"].map(
  (a) => ({ agent: a, fragments: jsonBlocks(a).map((b) => JSON.parse(b) as Fragment) }),
);
const wiringFragment = JSON.parse(jsonBlocks("composer")[0]) as Fragment;

let base: string;
let cache: string;
afterEach(() => vi.restoreAllMocks());
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ca skills "));
  cache = join(base, "icon cache");
  const icons = specialistFragments.flatMap((s) => s.fragments.flatMap((f) => (f.nodes as { icon: string }[]).map((x) => x.icon)));
  writeStubIconCache(cache, icons);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function run(args: string[]) {
  const c = { out: "", err: "" };
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (c.out += a.join(" ") + "\n"));
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  return main([...args, "--cache-dir", cache]).then((code) => {
    vi.restoreAllMocks();
    return { code, text: c.out + c.err, out: c.out };
  });
}

describe("the pipeline the architect skill prescribes", () => {
  it("merge, validate and render work on a diagrams/<slug>/ folder", async () => {
    const folder = join(base, "work dir", "diagrams", "contoso-landing-zone");
    const frags = join(folder, "fragments");
    mkdirSync(frags, { recursive: true });

    const sk = architect.body + reference;
    const skeleton = sk.match(/```json skeleton\r?\n([\s\S]*?)```/)![1];
    writeFileSync(join(frags, "skeleton.json"), skeleton);

    const paths: string[] = [];
    for (const s of specialistFragments) {
      s.fragments.forEach((f, i) => {
        const p = join(frags, `${s.agent}${i ? `-${i}` : ""}.json`);
        writeFileSync(p, JSON.stringify(f));
        paths.push(p);
      });
    }
    const wiring = join(frags, "wiring.json");
    writeFileSync(wiring, JSON.stringify(wiringFragment));
    const meta = join(frags, "meta.json");
    writeFileSync(meta, JSON.stringify({ title: "Contoso landing zone", summary: "A small hub and spoke.", requirements: ["R1"], useCases: ["U1"] }));

    const diagram = join(folder, "diagram.json");
    const merged = await run(["merge", "--out", diagram, "--meta", meta, ...paths, wiring]);
    expect(merged.code, merged.text).toBe(0);
    expect(existsSync(diagram)).toBe(true);

    const valid = await run(["validate", diagram]);
    expect(valid.code, valid.text).toBe(0);

    const rendered = await run(["render", diagram, "--formats", "png,html,pptx", "--out", folder]);
    expect(rendered.code, rendered.text).toBe(0);
    const files = readdirSync(folder).sort();
    for (const ext of ["png", "html", "pptx"]) expect(files.some((f) => f.endsWith(`.${ext}`)), ext).toBe(true);
    expect(rendered.out).toMatch(/Wrote:/);
  });
});
