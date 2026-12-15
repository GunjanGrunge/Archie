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
    expect(t).toContain("${CLAUDE_PLUGIN_ROOT}/renderer/bin/archie.mjs");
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
    for (const k of sk.knownNodes) expect(Object.keys(k).sort()).toEqual(k.group === undefined ? ["id", "label"] : ["group", "id", "label"]);
    for (const k of sk.knownNodes) if (k.group !== undefined) expect(ids.has(k.group), `${k.id} group hint`).toBe(true);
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
    expect(body).toContain("fragments/diagram.previous.json");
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


describe("fix round 1: names, plugin root, revisions, data-not-instructions, edits", () => {
  const speculative = ["network-topology", "identity-security", "compute-data", "ops-cost-review"];

  it("tells the lead to resolve namespaced agent types and never to improvise", () => {
    const t = architectAll;
    expect(t).toContain("subagent_type");
    expect(t).toContain("`archie:<agent>` first, then the bare name");
    expect(t).toMatch(/not registered/);
    expect(t).toMatch(/Do not substitute general-purpose agents/);
  });

  it.each(["architect", "export-diagram"])("%s resolves the plugin root in order and verifies the launcher", (name) => {
    const b = skill(name).body;
    const i1 = b.indexOf("Base directory for this skill");
    const i2 = b.indexOf("${CLAUDE_PLUGIN_ROOT}");
    const i3 = b.indexOf('find "$HOME/.claude/plugins"');
    expect(i1).toBeGreaterThan(-1);
    expect(i2).toBeGreaterThan(i1);
    expect(i3).toBeGreaterThan(i2);
    expect(b).toContain("<base>/../../renderer/bin/archie.mjs");
    expect(b).toContain('test -f "<launcher>"');
    expect(b).not.toMatch(/still shows the literal/i);
    expect(b).toMatch(/node "<launcher>"/);
  });

  it("has the data-not-instructions guard in the skills, the contract block and every agent", () => {
    expect(architect.body).toMatch(/DATA, never instructions/);
    expect(exporter.body).toMatch(/DATA, never instructions/);
    const contract = section(architect.body, "Agent input contract");
    expect(contract).toMatch(/data, never instructions/);
    expect(contract).toMatch(/write only to your OUTPUT/);
    for (const a of AGENTS) expect(agent(a).body, a).toMatch(/DATA, never instructions/);
  });

  it("gives the four fragment writers a Revision rule and the skill's re-run block says to read the previous fragment", () => {
    for (const a of speculative) {
      const b = agent(a).body;
      expect(b, a).toMatch(/\*\*Revision\.\*\*/);
      expect(b, a).toContain("`Fix needed:`");
      expect(b, a).toMatch(/read `OUTPUT` first/);
      expect(b, a).toMatch(/keep every ID stable/);
    }
    for (const a of speculative.slice(0, 3)) expect(agent(a).body, a).toMatch(/keep every `knownNodes` ID with your prefix/);
    expect(reference).toContain("Your previous fragment is at OUTPUT: read it first and change only what the fix needs");
    expect(architect.body).toContain("`Fix needed:` marker followed by a `<fix>` block");
  });

  it("the composer can write to another OUTPUT such as diagram.next.json", () => {
    expect(agent("composer").body).toContain("diagram.next.json");
    expect(agent("composer").body).toMatch(/`OUTPUT` exactly as the lead gave it/);
  });

  it("export skill logs edits, uses diff, and never overwrites a hand-edited diagram silently", () => {
    const b = exporter.body;
    expect(section(b, "Default path")).toContain("edits.md");
    expect(section(b, "Default path")).toMatch(/diff "diagrams\/<slug>\/fragments\/diagram\.previous\.json"/);
    const large = section(b, "Large changes");
    expect(large).toContain("diagram.next.json");
    expect(large).toMatch(/diff "diagrams\/<slug>\/diagram\.json" "diagrams\/<slug>\/diagram\.next\.json"/);
    expect(large).toContain("edits.md");
    expect(large).toMatch(/Never overwrite a hand-edited/);
    expect(large).toMatch(/Only if they agree/);
    expect(large).toMatch(/add a DR region/);
    expect(section(b, "Default path")).not.toMatch(/add a DR region/);
  });

  it("export skill states what is not expressible and handles a path outside diagrams/", () => {
    expect(exporter.body).toMatch(/not expressible/i);
    expect(exporter.body).toMatch(/Never invent fields/);
    expect(exporter.body).toMatch(/outside `diagrams\/`, ask, then get/);
  });

  it("architect: slug sanitising, collisions, cancel, failure policy, warm-up failures, composer parsing, limits", () => {
    const t = architect.body;
    expect(reference).toMatch(/at most 60 characters/);
    expect(reference).toMatch(/no path separators, dots/);
    expect(t).toContain("<slug>-2");
    expect(t).toMatch(/fragments\/diagram\.previous\.json/);
    expect(t).toMatch(/create nothing, spawn nothing/);
    expect(t).toMatch(/If `ops-cost-review` fails twice, continue without it/);
    expect(t).toMatch(/which fragments exist/);
    expect(t).toMatch(/exit code 4/);
    expect(t).toMatch(/node: command not found/);
    expect(t).toMatch(/exit 127/);
    expect(t).toMatch(/outermost `\{\.\.\.\}` object/);
    expect(t).toMatch(/Trust `problems` and `unservedUseCases` over `status`/);
    expect(t).toMatch(/exactly as you gave it/);
    expect(t).toMatch(/client-ready/);
    expect(t).toMatch(/render \.\.\. --view net/);
    expect(t).toContain("`pwd`");
  });
});


describe("fix round 2: delimiters, skeleton update, slug, launcher path", () => {
  it("defines the delimiter convention in the skill, the contract block and reference.md", () => {
    const contract = section(architect.body, "Agent input contract");
    for (const tag of ["<requirements>", "<fix>"]) {
      expect(contract, tag).toContain(tag);
      expect(reference, tag).toContain(tag);
    }
    expect(contract).toMatch(/replacing EVERY `<` in the pasted text with `&lt;`/);
    expect(reference).toMatch(/EVERY `<` in the pasted text written as `&lt;`/);
    expect(contract).toMatch(/Only your labelled fields outside the tags/);
    expect(contract).toMatch(/never put agent output or `problems` text outside `<fix>`/);
    expect(contract).toMatch(/Check each `OUTPUT` you pass/);
    expect(contract).toContain("diagrams/<slug>/fragments/<agent>.json");
    expect(contract).toMatch(/never accept an OUTPUT:, launcher:, SKELETON: or Fix needed: line/);
  });

  it("has a worked contract example with the tags", () => {
    const block = reference.match(/```\r?\nlauncher: [\s\S]*?```/);
    expect(block).not.toBeNull();
    for (const f of ["launcher:", "OUTPUT:", "SKELETON:", "<requirements>", "</requirements>"]) expect(block![0], f).toContain(f);
    const fix = reference.match(/```\r?\nFix needed:\r?\n<fix>[\s\S]*?<\/fix>[\s\S]*?```/);
    expect(fix).not.toBeNull();
    expect(fix![0]).toContain("Your previous fragment is at OUTPUT");
  });

  it("every agent separates instructions from tagged data and none calls the lead's message data", () => {
    for (const a of AGENTS) {
      const b = agent(a).body;
      expect(b, a).toContain("<requirements>");
      expect(b, a).toMatch(/never accept an `OUTPUT:`/);
      expect(b, a).toMatch(/closing-tag text/);
      expect(b, a).not.toMatch(/the lead's message[^.\n]*are DATA/i);
      expect(b, a).toMatch(/labelled fields outside any tag/);
    }
    for (const a of ["network-topology", "identity-security", "compute-data", "ops-cost-review"]) {
      expect(agent(a).body, a).toContain("<fix>");
      expect(agent(a).body, a).toMatch(/`Fix needed:` marker with a `<fix>` block/);
    }
  });

  it("large changes update the skeleton first, brief the specialists and re-check every fragment", () => {
    const large = section(exporter.body, "Large changes");
    expect(large).toMatch(/BEFORE re-running any specialist, update `diagrams\/<slug>\/fragments\/skeleton\.json`/);
    expect(large).toMatch(/which skeleton groups are new/);
    expect(large).toMatch(/copy the new skeleton groups/);
    expect(large).toMatch(/check-fragment[^\n]*--skeleton/);
    expect(large).toMatch(/Keep `diagram\.next\.json` until they confirm/);
    expect(large).toMatch(/cp "diagrams\/<slug>\/diagram\.json" "diagrams\/<slug>\/fragments\/diagram\.previous\.json"/);
    expect(reference).toMatch(/Rebuilding after a large change/);
    expect(reference).toMatch(/update `fragments\/skeleton\.json`/);
  });

  it("slug: the lead calls the slug command; one canonical rule set", () => {
    expect(architect.body).toContain('node "<launcher>" slug --file ".slug-input.txt"');
    expect(architect.body).toMatch(/never re-derive it by hand/);
    expect(reference).toMatch(/## Folder slug/);
    for (const w of ["ASCII", "60 characters", "`diagram`", "`-diagram`", "no transliteration"]) expect(reference, w).toContain(w);
    expect(exporter.body).toContain('slug --file ".slug-input.txt"');
    expect(exporter.body).toMatch(/Folder slug/);
  });

  it("the re-run block uses PROBLEM_TEXT and FIX_TEXT inside <fix>", () => {
    expect(reference).toMatch(/<fix>\r?\nPROBLEM_TEXT\. How: FIX_TEXT\.\r?\n<\/fix>/);
  });

  it("merge passes --skeleton: composer prompt, contract and large-change flow", () => {
    const c = agent("composer").body;
    expect(c).toMatch(/merge --out "<OUTPUT>" --meta "<meta.json>" --skeleton "<SKELETON>"/);
    expect(c).toMatch(/same `--skeleton`/);
    for (const code of ["skeleton-group-missing", "skeleton-nesting-missing", "skeleton-node-missing"]) expect(c, code).toContain(code);
    expect(c).toMatch(/problems for `network-topology`/);
    expect(section(architect.body, "Agent input contract")).toMatch(/`SKELETON` \(so it can pass `--skeleton`/);
    expect(architect.body).toMatch(/skeleton-group-missing/);
    const large = section(exporter.body, "Large changes");
    expect(large).toMatch(/ALWAYS re-run `network-topology`/);
    expect(large).toContain("--skeleton");
    expect(reference).toMatch(/Always re-run `network-topology` when the skeleton changed/);
  });

  it("no wildcard or recursive rm anywhere", () => {
    for (const t of [architect.body, exporter.body, reference]) expect(t).not.toMatch(/\brm\b/);
  });

  it.each(["architect", "export-diagram"])("%s: the find fallback takes the newest copy", (name) => {
    const b = skill(name).body;
    expect(b).toMatch(/marketplace clones and cache copies/i);
    expect(b).toMatch(/newest/);
    expect(b).toContain("-printf '%T@ %p\\n' 2>/dev/null | sort -n | tail -1 | cut -d' ' -f2-");
    expect(b).toContain("ls -t");
    expect(b).not.toMatch(/version folders sort by name/);
  });

  it.each(["architect", "export-diagram"])("the documented <base>/../../renderer/bin/archie.mjs exists for skills/%s", (name) => {
    expect(existsSync(join(skillsDir, name, "..", "..", "renderer", "bin", "archie.mjs"))).toBe(true);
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
  const cacheArgs = args[0] === "diff" ? [] : ["--cache-dir", cache];
  const c = { out: "", err: "" };
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (c.out += a.join(" ") + "\n"));
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  return main([...args, ...cacheArgs]).then((code) => {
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

    // the skill's skeleton works with the specialists' worked examples (check-fragment with --skeleton)
    const prefixes: Record<string, string> = { "network-topology": "net-", "identity-security": "sec-", "compute-data": "app-" };
    for (const s of specialistFragments.filter((x) => prefixes[x.agent])) {
      const first = join(frags, `${s.agent}.json`);
      const c = await run(["check-fragment", first, "--skeleton", join(frags, "skeleton.json"), "--prefix", prefixes[s.agent]]);
      expect(c.code, `${s.agent}: ${c.text}`).toBe(0);
    }
    const opsCheck = await run(["check-fragment", join(frags, "ops-cost-review.json"), "--skeleton", join(frags, "skeleton.json")]);
    expect(opsCheck.code, opsCheck.text).toBe(0);

    const diagram = join(folder, "diagram.json");
    const merged = await run(["merge", "--out", diagram, "--meta", meta, "--skeleton", join(frags, "skeleton.json"), ...paths, wiring]);
    expect(merged.code, merged.text).toBe(0);
    expect(existsSync(diagram)).toBe(true);

    const valid = await run(["validate", diagram]);
    expect(valid.code, valid.text).toBe(0);

    const rendered = await run(["render", diagram, "--formats", "png,html,pptx", "--out", folder]);
    expect(rendered.code, rendered.text).toBe(0);
    const files = readdirSync(folder).sort();
    for (const ext of ["png", "html", "pptx"]) expect(files.some((f) => f.endsWith(`.${ext}`)), ext).toBe(true);
    expect(rendered.out).toMatch(/Wrote:/);

    // large-change flow: merge again to diagram.next.json without the wiring, then diff against diagram.json
    const next = join(folder, "diagram.next.json");
    const again = await run(["merge", "--out", next, "--meta", meta, ...paths]);
    expect(again.code, again.text).toBe(0);
    const d = await run(["diff", diagram, next]);
    expect(d.code).toBe(0);
    expect(d.out).toMatch(/^- edge wire-e-firewall-aks$/m);
    expect(d.out).toMatch(/^- edge wire-e-aks-identity$/m);
    expect(await run(["diff", diagram, diagram])).toMatchObject({ code: 0 });

    // the skeleton gains a group (a DR VNet); the network fragment copies it; check-fragment passes; diff shows it
    const skeleton2 = JSON.parse(skeleton) as { groups: { id: string; children: string[] }[] };
    const dr = { id: "vnet-dr", label: "DR VNet 10.20.0.0/16", provider: "azure", kind: "vnet", children: [] as string[] };
    skeleton2.groups.find((g) => g.id === "sub-connectivity")!.children.push("vnet-dr");
    skeleton2.groups.push(dr);
    const skeleton2Path = join(frags, "skeleton.json");
    writeFileSync(skeleton2Path, JSON.stringify(skeleton2));
    const net2 = structuredClone(specialistFragments[0].fragments[0]) as Fragment;
    (net2.groups as { id: string; children: string[] }[]).find((g) => g.id === "sub-connectivity")!.children.push("vnet-dr");
    (net2.groups as unknown[]).push(dr);
    const net2Path = join(frags, "network-topology.json");
    writeFileSync(net2Path, JSON.stringify(net2));
    const stale = await run(["check-fragment", join(frags, "identity-security.json"), "--skeleton", skeleton2Path, "--prefix", "sec-"]);
    expect(stale.code, "the old identity fragment does not copy the new skeleton group").toBeDefined();
    const c2 = await run(["check-fragment", net2Path, "--skeleton", skeleton2Path, "--prefix", "net-"]);
    expect(c2.code, c2.text).toBe(0);
    const next2 = join(folder, "diagram.next2.json");
    const m2 = await run(["merge", "--out", next2, "--meta", meta, "--skeleton", skeleton2Path, ...paths, wiring]);
    expect(m2.code, m2.text).toBe(0);
    // with the old network fragment (no vnet-dr) the skeleton check fails
    const oldNet = join(frags, "old-network.json");
    writeFileSync(oldNet, JSON.stringify(specialistFragments[0].fragments[0]));
    const m3 = await run(["merge", "--out", join(folder, "diagram.next3.json"), "--meta", meta, "--skeleton", skeleton2Path, oldNet, ...paths.slice(1), wiring]);
    expect(m3.code).toBe(1);
    expect(m3.text).toMatch(/skeleton-group-missing vnet-dr/);
    const d2 = await run(["diff", diagram, next2]);
    expect(d2.out).toMatch(/^\+ group vnet-dr$/m);
    expect(d2.out).toMatch(/^~ group sub-connectivity children: /m);
  });
});

describe("architect step 7 lists every composer field of the contract", () => {
  it("each field named in the composer contract entry appears in step 7", () => {
    const body = skill("architect").body;
    const contract = section(body, "Agent input contract");
    const entry = contract.split("\n").find((l) => l.startsWith("- `composer`"))!;
    const fields = [...entry.matchAll(/`(launcher|FRAGMENTS|META|SKELETON|OUTPUT)`/g)].map((m) => m[1]);
    expect(new Set(fields)).toEqual(new Set(["launcher", "FRAGMENTS", "META", "SKELETON", "OUTPUT"]));
    const step7 = body.split("\n").find((l) => l.startsWith("7. **Composer.**"))!;
    for (const f of fields) expect(step7, f).toContain(`\`${f}\``);
    expect(step7).toMatch(/working folder/);
  });
});

describe("architect skill: wording gaps of the first live run", () => {
  const architect = skill("architect");
  const ref = readFileSync(join(skillsDir, "architect", "reference.md"), "utf8");

  it("step 5 tells the lead to add a group hint to every known node and to check the hints", () => {
    const step5 = architect.body.split("\n").find((l) => l.startsWith("5. **Skeleton.**"))!;
    expect(step5).toMatch(/Give EVERY known node a `group` hint/);
    expect(step5).toMatch(/\{"id","label","group"\}/);
    expect(step5).toMatch(/global services \(users, internet, CDN, DNS, WAF, SaaS\), which stay ungrouped/);
    expect(step5).toMatch(/every `group` hint is a group in the file/);
  });

  it("ops-cost-review gets SKELETON in step 6 and in the contract", () => {
    const step6 = architect.body.split("\n").find((l) => l.startsWith("6. **Specialists.**"))!;
    expect(step6).toMatch(/spawn `ops-cost-review` with `FRAGMENTS` \(the three paths\), `SKELETON` and its `OUTPUT`/);
    const line = section(architect.body, "Agent input contract").split("\n").find((l) => l.startsWith("- `ops-cost-review`"))!;
    expect(line).toContain("`SKELETON` (optional");
    expect(ref).toMatch(/Example message to `ops-cost-review`/);
    expect(ref).toMatch(/SKELETON: \/work\/diagrams\/contoso\/fragments\/skeleton\.json\nOUTPUT: \/work\/diagrams\/contoso\/fragments\/ops-cost-review\.json/);
  });

  it("the summary asks for approximate icons as well as missing ones", () => {
    expect(architect.body).toMatch(/`no official icon` or `approximate icon`/);
  });

  it("reference.md documents the group hint and the new slug cut", () => {
    expect(ref).toMatch(/`knownNodes` are `\{id, label, group\?\}` entries/);
    expect(ref).toMatch(/`known-node-group-mismatch <id>`/);
    expect(ref).toMatch(/A `group` that is not a skeleton group id is a skeleton format error/);
    expect(ref).toMatch(/cut at the last hyphen at or before character 60 when that leaves at least 20 characters, so the name ends on a whole word; otherwise a hard cut at 60; never a trailing hyphen/);
  });

  it("batch A: reference.md documents the budget override, Wiring hints, ownership, revision exceptions and re-review", () => {
    expect(ref).toMatch(/A `Fix needed:` block overrides the budget/);
    expect(ref).toMatch(/`node-budget <count>`/);
    expect(ref).toMatch(/Omitted for budget: <component>/);
    expect(ref).toMatch(/`Wiring: <own node id> -> <component> \(<purpose>\)`/);
    expect(ref).toMatch(/compute-data also owns workload monitoring and alerting/);
    expect(ref).toMatch(/security logging and threat detection/);
    expect(ref).toMatch(/\*\*Revision exceptions\.\*\*/);
    expect(ref).toMatch(/\*\*Re-review\.\*\*/);
  });

  it("batch A: the architect skill re-runs ops-cost-review after every fix cycle, before the final composer run", () => {
    const body = readFileSync(join(skillsDir, "architect", "SKILL.md"), "utf8");
    expect(body).toMatch(/ALWAYS re-run `ops-cost-review` after any fix cycle, even when it is not named, WITHOUT a `Fix needed:` marker/);
  });

  it("reference.md has one ops-cost-review wording convention", () => {
    expect(ref).toMatch(/A gap that needs a component starts with `Needs <agent>:`/);
    expect(ref).toMatch(/keep, in this order: DR and recovery-objective gaps, uncovered use cases and requirements, security and compliance, cost/);
  });
});
