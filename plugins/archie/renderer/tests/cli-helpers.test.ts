import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { main } from "../src/cli.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

const AZURE = [
  "azure.firewall",
  "azure.firewall-policy",
  "azure.key-vault",
  "azure.virtual-network",
  "azure.virtual-network-gateway",
  "azure.kubernetes-service",
];

let base: string; // temp folder with spaces and non-ASCII characters
let cache: string;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ca helpers Größe "));
  cache = join(base, "icon cache");
  writeStubIconCache(cache, [...AZURE, "aws.vpc", "gcp.cloud-run"]);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function capture() {
  const c = { out: "", err: "" };
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (c.out += a.join(" ") + "\n"));
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  return c;
}
afterEach(() => vi.restoreAllMocks());

let n = 0;
function write(name: string, value: unknown): string {
  const dir = join(base, `${n++} dir ü`);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, typeof value === "string" ? value : JSON.stringify(value));
  return p;
}
const lines = (s: string) => s.split("\n").filter(Boolean);

describe("list-icons", () => {
  it("prints sorted catalog IDs of one provider, one per line", async () => {
    const c = capture();
    expect(await main(["list-icons", "--provider", "azure", "--cache-dir", cache])).toBe(0);
    expect(lines(c.out)).toEqual([...AZURE].sort());
  });

  it("includes built-in generic and onprem icons", async () => {
    const c = capture();
    expect(await main(["list-icons", "--provider", "generic", "--cache-dir", cache])).toBe(0);
    expect(lines(c.out)).toEqual(
      ["api", "container", "database", "function", "internet", "monitor", "network", "queue", "security", "server", "service", "storage", "user"].map((n) => `generic.${n}`),
    );
    const d = capture();
    expect(await main(["list-icons", "--provider", "onprem", "--cache-dir", cache])).toBe(0);
    expect(lines(d.out)).toEqual(["onprem.datacenter", "onprem.firewall", "onprem.server"]);
  });

  it("--labels adds a tab and the human label", async () => {
    const c = capture();
    await main(["list-icons", "--provider", "azure", "--query", "key vault", "--labels", "--cache-dir", cache]);
    const [line] = lines(c.out);
    expect(line.startsWith("azure.key-vault\t")).toBe(true);
    expect(line.split("\t")[1]).toMatch(/key vault/i);
  });

  it("--query is case-insensitive and every word must match", async () => {
    let c = capture();
    await main(["list-icons", "--provider", "azure", "--query", "FIREWALL", "--cache-dir", cache]);
    expect(lines(c.out)).toEqual(["azure.firewall", "azure.firewall-policy"]);
    vi.restoreAllMocks();
    c = capture();
    await main(["list-icons", "--provider", "azure", "--query", "firewall policy", "--cache-dir", cache]);
    expect(lines(c.out)).toEqual(["azure.firewall-policy"]);
    vi.restoreAllMocks();
    c = capture();
    await main(["list-icons", "--provider", "azure", "--query", "firewall kubernetes", "--cache-dir", cache]);
    expect(lines(c.out)).toEqual([]);
  });

  it("treats unquoted extra words after --query as part of the query", async () => {
    const c = capture();
    expect(await main(["list-icons", "--provider", "azure", "--query", "firewall", "policy", "--cache-dir", cache])).toBe(0);
    expect(lines(c.out)).toEqual(["azure.firewall-policy"]);
  });

  it("--query also matches aliases", async () => {
    // "AzFW" is an alias in src/icons/aliases.json that appears in neither the id nor the label.
    const c = capture();
    await main(["list-icons", "--provider", "azure", "--query", "azfw", "--cache-dir", cache]);
    expect(lines(c.out)).toEqual(["azure.firewall"]);
  });

  it("--limit caps the output and notes truncation on stderr", async () => {
    const c = capture();
    expect(await main(["list-icons", "--provider", "azure", "--limit", "2", "--cache-dir", cache])).toBe(0);
    expect(lines(c.out)).toEqual([...AZURE].sort().slice(0, 2));
    expect(c.err).toMatch(/2 of 6/);
  });

  it("says so on stderr (and prints nothing) when no icon matches", async () => {
    const c = capture();
    expect(await main(["list-icons", "--provider", "azure", "--query", "zzz-nothing", "--cache-dir", cache])).toBe(0);
    expect(c.out).toBe("");
    expect(c.err).toContain('no icons match "zzz-nothing" for azure');
  });

  it("rejects --limit that is not a positive integer", async () => {
    const c = capture();
    expect(await main(["list-icons", "--provider", "azure", "--limit", "0", "--cache-dir", cache])).toBe(2);
    expect(c.err).toMatch(/--limit/);
  });

  it("exits 2 with a one-line message listing valid providers for an unknown or missing provider", async () => {
    let c = capture();
    expect(await main(["list-icons", "--provider", "oracle", "--cache-dir", cache])).toBe(2);
    expect(c.err).toMatch(/azure, aws, gcp, onprem, generic/);
    expect(c.err.trim().split("\n")).toHaveLength(1);
    vi.restoreAllMocks();
    c = capture();
    expect(await main(["list-icons", "--cache-dir", cache])).toBe(2);
    expect(c.err).toMatch(/--provider/);
  });
});

// ---------------------------------------------------------------------------

const META = {
  title: "Test diagram",
  summary: "A test.",
  requirements: ["R1"],
  useCases: ["U1"],
};
const frag = (over: Record<string, unknown> = {}) => ({
  nodes: [],
  groups: [],
  edges: [],
  assumptions: [],
  risks: [],
  openQuestions: [],
  securityNotes: [],
  costNotes: [],
  ...over,
});
const node = (id: string, icon = "azure.firewall", extra: Record<string, unknown> = {}) => ({ id, label: id, icon, ...extra });
const group = (id: string, children: string[], extra: Record<string, unknown> = {}) => ({
  id,
  label: id,
  provider: "azure",
  kind: "vnet",
  children,
  ...extra,
});

async function merge(frags: unknown[], meta: unknown = META) {
  const out = join(base, `${n++} out ö`, "diagram.json");
  const metaPath = write("meta.json", meta);
  const paths = frags.map((f, i) => write(`frag ${i}.json`, f));
  const c = capture();
  const code = await main(["merge", "--out", out, "--meta", metaPath, ...paths, "--cache-dir", cache]);
  return { code, out, text: c.out + c.err, paths };
}

describe("merge", () => {
  it("merges fragments in order, sets schemaVersion, pretty-prints with 2 spaces and a trailing newline", async () => {
    const r = await merge([
      frag({ nodes: [node("net-a")], assumptions: ["A1"] }),
      frag({ nodes: [node("sec-b", "azure.key-vault")], edges: [{ id: "e-1", from: "net-a", to: "sec-b", label: "HTTPS" }], assumptions: ["A2"] }),
    ]);
    expect(r.code, r.text).toBe(0);
    const text = readFileSync(r.out, "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2) + "\n");
    const d = JSON.parse(text);
    expect(d.schemaVersion).toBe(1);
    expect(d.title).toBe("Test diagram");
    expect(d.requirements).toEqual(["R1"]);
    expect(d.nodes.map((x: { id: string }) => x.id)).toEqual(["net-a", "sec-b"]);
    expect(d.assumptions).toEqual(["A1", "A2"]);
    expect(Object.keys(d).slice(0, 3)).toEqual(["schemaVersion", "title", "summary"]);
  });

  it("collapses identical duplicate nodes and edges silently", async () => {
    const r = await merge([
      frag({ nodes: [node("a"), node("b")], edges: [{ id: "e", from: "a", to: "b" }] }),
      frag({ nodes: [node("a")], edges: [{ id: "e", from: "a", to: "b" }] }),
    ]);
    expect(r.code, r.text).toBe(0);
    const d = JSON.parse(readFileSync(r.out, "utf8"));
    expect(d.nodes).toHaveLength(2);
    expect(d.edges).toHaveLength(1);
    expect(r.text).not.toMatch(/conflict/);
  });

  it("reports differing duplicate nodes as a conflict naming the files, exits 1 and writes nothing", async () => {
    const r = await merge([frag({ nodes: [node("a")] }), frag({ nodes: [node("a", "azure.key-vault")] })]);
    expect(r.code).toBe(1);
    expect(existsSync(r.out)).toBe(false);
    expect(r.text).toMatch(/conflict node a /);
    expect(r.text).toContain("frag 0.json");
    expect(r.text).toContain("frag 1.json");
  });

  it("reports differing duplicate edges as a conflict", async () => {
    const r = await merge([
      frag({ nodes: [node("a"), node("b")], edges: [{ id: "e", from: "a", to: "b", label: "x" }] }),
      frag({ edges: [{ id: "e", from: "a", to: "b", label: "y" }] }),
    ]);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/conflict edge e /);
    expect(existsSync(r.out)).toBe(false);
  });

  it("merges the children of a group declared in several fragments (union, order preserved)", async () => {
    const r = await merge([
      frag({ nodes: [node("net-a")], groups: [group("vnet", ["net-a"])] }),
      frag({ nodes: [node("app-b"), node("app-c")], groups: [group("vnet", ["app-b", "net-a", "app-c"])] }),
    ]);
    expect(r.code, r.text).toBe(0);
    const d = JSON.parse(readFileSync(r.out, "utf8"));
    expect(d.groups).toHaveLength(1);
    expect(d.groups[0].children).toEqual(["net-a", "app-b", "app-c"]);
  });

  it("reports a group with the same id but a different label, provider or kind as a conflict", async () => {
    for (const diff of [{ label: "Other" }, { provider: "aws" }, { kind: "subnet" }]) {
      const r = await merge([frag({ groups: [group("g", [])] }), frag({ groups: [group("g", [], diff)] })]);
      expect(r.code).toBe(1);
      expect(r.text).toMatch(/conflict group g /);
      expect(existsSync(r.out)).toBe(false);
    }
  });

  it("de-duplicates strings case-insensitively after whitespace normalising, keeping order", async () => {
    const r = await merge(
      [
        frag({ assumptions: ["Region is West Europe", "  second  one "], risks: ["Single firewall"], costNotes: ["Firewall is a cost driver"] }),
        frag({ assumptions: ["region is  west europe", "Third"], risks: ["single FIREWALL "], securityNotes: ["MFA"], openQuestions: ["Q?"] }),
      ],
      { ...META, openQuestions: ["q?", "Meta question"] },
    );
    expect(r.code, r.text).toBe(0);
    const d = JSON.parse(readFileSync(r.out, "utf8"));
    expect(d.assumptions).toEqual(["Region is West Europe", "second one", "Third"]);
    expect(d.risks).toEqual(["Single firewall"]);
    expect(d.openQuestions).toEqual(["q?", "Meta question"]);
    expect(d.securityNotes).toEqual(["MFA"]);
    expect(d.costNotes).toEqual(["Firewall is a cost driver"]);
  });

  it("reports a dangling edge and writes nothing", async () => {
    const r = await merge([frag({ nodes: [node("a")], edges: [{ id: "e", from: "a", to: "ghost" }] })]);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error dangling-edge ghost/);
    expect(existsSync(r.out)).toBe(false);
  });

  it("reports a child missing from every fragment by name and writes nothing", async () => {
    const r = await merge([frag({ nodes: [node("a")], groups: [group("g", ["a", "missing-node"])] })]);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error unknown-child missing-node .*missing-node/);
    expect(existsSync(r.out)).toBe(false);
  });

  it("prints unknown-icon as a warning but still writes the file and exits 0", async () => {
    const r = await merge([frag({ nodes: [node("a", "azure.no-such-service")] })]);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/warning unknown-icon a /);
    expect(existsSync(r.out)).toBe(true);
  });

  it("lets meta supply the other arrays too and tolerates fragments with missing keys", async () => {
    const r = await merge([{ nodes: [node("a")] }, {}], { ...META, assumptions: ["From meta"], risks: ["R"] });
    expect(r.code, r.text).toBe(0);
    const d = JSON.parse(readFileSync(r.out, "utf8"));
    expect(d.assumptions).toEqual(["From meta"]);
    expect(d.risks).toEqual(["R"]);
    expect(d.edges).toEqual([]);
  });

  it("exits 2 for unreadable or invalid JSON files and writes nothing", async () => {
    const good = write("good.json", frag());
    const meta = write("meta.json", META);
    const out = join(base, `${n++} o`, "d.json");
    const run = async (...args: string[]) => {
      const c = capture();
      const code = await main(["merge", "--out", out, ...args, "--cache-dir", cache]);
      vi.restoreAllMocks();
      return { code, err: c.err };
    };
    const missing = await run("--meta", meta, good, join(base, "nope.json"));
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/nope\.json/);
    const bad = await run("--meta", meta, write("bad.json", "{ not json"));
    expect(bad.code).toBe(2);
    expect(bad.err).toMatch(/bad\.json/);
    expect((await run("--meta", write("m.json", "[]"), good)).code).toBe(2);
    expect((await run("--meta", meta, write("f.json", { nodes: "x" }))).code).toBe(2);
    expect(existsSync(out)).toBe(false);
  });

  it("is a usage error without --out, --meta or any fragment", async () => {
    const meta = write("meta.json", META);
    const f = write("f.json", frag());
    capture();
    expect(await main(["merge", "--meta", meta, f])).toBe(2);
    expect(await main(["merge", "--out", join(base, "x.json"), f])).toBe(2);
    expect(await main(["merge", "--out", join(base, "x.json"), "--meta", meta])).toBe(2);
  });

  it("warns on stderr about unknown fragment keys (file and key) but still merges", async () => {
    const r = await merge([{ ...frag({ nodes: [node("a")] }), securityNote: ["typo"] }]);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/warning unknown-key .*frag 0\.json securityNote/);
    expect(JSON.parse(readFileSync(r.out, "utf8")).securityNotes).toEqual([]);
  });

  it("writes atomically: no temporary file is left next to the output", async () => {
    const r = await merge([frag({ nodes: [node("a")] })]);
    expect(r.code, r.text).toBe(0);
    expect(readdirSync(dirname(r.out))).toEqual(["diagram.json"]);
  });

  it("a failed write leaves the previous output file intact (the temp file is the only thing written first)", async () => {
    const out = join(base, `${n++} atomic`, "diagram.json");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, "OLD CONTENT");
    // Occupy the temp name with a folder so writing the temp file fails before anything touches `out`.
    mkdirSync(`${out}.tmp-${process.pid}`);
    capture();
    const meta = write("meta.json", META);
    const f = write("f.json", frag({ nodes: [node("a")] }));
    await expect(main(["merge", "--out", out, "--meta", meta, f, "--cache-dir", cache])).rejects.toThrow();
    expect(readFileSync(out, "utf8")).toBe("OLD CONTENT");
  });

  it("removes its temp file when the final rename fails", async () => {
    const out = join(base, `${n++} atomic2`, "diagram.json");
    mkdirSync(out, { recursive: true }); // a folder where the file should go: the rename cannot succeed
    capture();
    const meta = write("meta.json", META);
    const f = write("f.json", frag({ nodes: [node("a")] }));
    await expect(main(["merge", "--out", out, "--meta", meta, f, "--cache-dir", cache])).rejects.toThrow();
    expect(readdirSync(dirname(out))).toEqual(["diagram.json"]);
  });

  it("produces a file that `validate` accepts", async () => {
    const r = await merge([frag({ nodes: [node("a"), node("b")], edges: [{ id: "e", from: "a", to: "b" }] })]);
    expect(r.code, r.text).toBe(0);
    vi.restoreAllMocks();
    const c = capture();
    expect(await main(["validate", r.out, "--cache-dir", cache])).toBe(0);
    expect(c.out).toMatch(/valid/);
  });
});

// ---------------------------------------------------------------------------

describe("check-fragment", () => {
  const SKELETON = {
    groups: [
      { id: "tenant", label: "Tenant", provider: "azure", kind: "management-group", children: ["sub-app"] },
      { id: "sub-app", label: "App subscription", provider: "azure", kind: "subscription", children: [] },
    ],
    knownNodes: [{ id: "net-internet", label: "Internet" }],
  };
  const good = () =>
    frag({
      nodes: [node("app-a", "azure.firewall", { note: "Does a thing for a reason." }), node("app-b", "azure.key-vault", { note: "Stores secrets." })],
      groups: [{ id: "sub-app", label: "App subscription", provider: "azure", kind: "subscription", children: ["app-a", "app-b"] }],
      edges: [{ id: "app-e-1", from: "app-a", to: "app-b", label: "x" }],
    });

  async function check(fragment: unknown, withSkeleton = true, extra: string[] = []) {
    const f = write("fragment.json", fragment);
    const args = ["check-fragment", f, "--cache-dir", cache, ...extra];
    if (withSkeleton) args.push("--skeleton", write("skeleton.json", SKELETON));
    const c = capture();
    const code = await main(args);
    vi.restoreAllMocks();
    return { code, text: c.out + c.err };
  }

  it("accepts a good fragment, with and without a skeleton", async () => {
    expect((await check(good())).code).toBe(0);
    const r = await check(good(), false);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/Fragment is valid/);
  });

  it("reports missing and unknown keys and non-array values", async () => {
    const f: Record<string, unknown> = good();
    delete f.costNotes;
    f.securityNote = [];
    f.risks = "x";
    const r = await check(f);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error missing-key costNotes/);
    expect(r.text).toMatch(/error unknown-key securityNote/);
    expect(r.text).toMatch(/error not-array risks/);
  });

  it("treats an icon that is not in the catalog as an error", async () => {
    const f = good();
    f.nodes[0].icon = "azure.made-up-service";
    const r = await check(f);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error unknown-icon app-a .*azure\.made-up-service/);
  });

  it("reports duplicate ids, non-kebab ids and missing notes", async () => {
    const f = good();
    f.nodes.push(node("app-a", "azure.firewall", { note: "dup" }), node("App_C", "azure.firewall", { note: " " }));
    const r = await check(f);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error duplicate-id app-a/);
    expect(r.text).toMatch(/error bad-id App_C/);
    expect(r.text).toMatch(/error missing-note App_C/);
  });

  it("checks edge ends and group children, allowing skeleton groups and known nodes", async () => {
    const f = good();
    f.edges.push({ id: "app-e-2", from: "app-a", to: "ghost" }, { id: "app-e-3", from: "net-internet", to: "app-a" });
    f.groups[0].children.push("nowhere", "tenant");
    const r = await check(f);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error dangling-edge ghost/);
    expect(r.text).not.toMatch(/dangling-edge net-internet/);
    expect(r.text).toMatch(/error unknown-child nowhere/);
    expect(r.text).not.toMatch(/unknown-child tenant/);
    // without the skeleton the known node is not known either
    const r2 = await check(f, false);
    expect(r2.text).toMatch(/dangling-edge net-internet/);
  });

  it("requires skeleton groups to be copied exactly and only warns about new groups", async () => {
    const f = good();
    f.groups[0].label = "Changed";
    f.groups.push({ id: "app-snet", label: "Subnet", provider: "azure", kind: "subnet", children: [] });
    const r = await check(f);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error skeleton-mismatch sub-app .*label/);
    expect(r.text).toMatch(/warning new-group app-snet/);
  });

  it("exits 2 for unreadable JSON, a missing skeleton file and non-objects", async () => {
    const c = capture();
    expect(await main(["check-fragment", join(base, "nope.json"), "--cache-dir", cache])).toBe(2);
    expect(await main(["check-fragment", write("bad.json", "{ no"), "--cache-dir", cache])).toBe(2);
    expect(await main(["check-fragment", write("arr.json", "[]"), "--cache-dir", cache])).toBe(2);
    expect(await main(["check-fragment", write("ok.json", good()), "--skeleton", join(base, "nosk.json"), "--cache-dir", cache])).toBe(2);
    expect(c.err).toMatch(/nope\.json/);
  });

  it("is read-only: the fragment file and its folder are unchanged after a run", async () => {
    const f = write("fragment.json", good());
    const sk = write("skeleton.json", SKELETON);
    const before = { text: readFileSync(f, "utf8"), mtime: statSync(f).mtimeMs, skMtime: statSync(sk).mtimeMs, dir: readdirSync(dirname(f)) };
    capture();
    expect(await main(["check-fragment", f, "--skeleton", sk, "--prefix", "app-", "--cache-dir", cache])).toBeGreaterThanOrEqual(0);
    expect(readFileSync(f, "utf8")).toBe(before.text);
    expect(statSync(f).mtimeMs).toBe(before.mtime);
    expect(statSync(sk).mtimeMs).toBe(before.skMtime);
    expect(readdirSync(dirname(f))).toEqual(before.dir);
  });

  it("with --prefix: every known node with that prefix must exist, other prefixes are foreign, skeleton groups are fine", async () => {
    const sk = { ...SKELETON, knownNodes: [{ id: "app-promised", label: "P" }, { id: "net-internet", label: "I" }, { id: "app-also", label: "A" }] };
    const f = good();
    f.nodes.push(node("sec-intruder", "azure.firewall", { note: "Belongs to another agent." }));
    f.edges.push({ id: "net-e-wrong", from: "app-a", to: "app-b", label: "x" });
    const c = capture();
    const code = await main(["check-fragment", write("f.json", f), "--skeleton", write("s.json", sk), "--prefix", "app-", "--cache-dir", cache]);
    vi.restoreAllMocks();
    expect(code).toBe(1);
    expect(c.out).toMatch(/error missing-known-node app-promised/);
    expect(c.out).toMatch(/error missing-known-node app-also/);
    expect(c.out).not.toMatch(/missing-known-node net-internet/);
    expect(c.out).toMatch(/error foreign-prefix sec-intruder/);
    expect(c.out).toMatch(/error foreign-prefix net-e-wrong/);
    expect(c.out).not.toMatch(/foreign-prefix sub-app/); // a copied skeleton group
  });

  it("with --prefix other than net-, a group that is not in the skeleton is an error; for net- a warning with the allowed-only wording", async () => {
    const f = good();
    f.groups.push({ id: "app-snet", label: "Subnet", provider: "azure", kind: "subnet", children: [] });
    expect((await check(f, true, ["--prefix", "app-"])).text).toMatch(/error new-group app-snet/);
    const net = await check(f, true, ["--prefix", "net-"]);
    expect(net.text).toMatch(/warning new-group app-snet .*allowed only for network-topology/);
  });

  it("rejects a malformed --prefix as a usage error", async () => {
    const c = capture();
    expect(await main(["check-fragment", write("f.json", good()), "--prefix", "App", "--cache-dir", cache])).toBe(2);
    expect(c.err).toMatch(/--prefix/);
  });

  it("flags edges without a label, self-loops and non-string entries in the text arrays", async () => {
    const f = good();
    f.edges.push({ id: "app-e-nolabel", from: "app-a", to: "app-b" }, { id: "app-e-self", from: "app-a", to: "app-a", label: "x" });
    f.assumptions.push(42, ["nested"]);
    const r = await check(f);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/error missing-edge-label app-e-nolabel/);
    expect(r.text).toMatch(/error self-loop app-e-self/);
    expect(r.text).toMatch(/error bad-text-entry assumptions\[0\]/);
    expect(r.text).toMatch(/error bad-text-entry assumptions\[1\]/);
  });
});

// ---------------------------------------------------------------------------

describe("exact icon ids (aliases are not accepted as ids)", () => {
  const spellings: [string, string][] = [
    ["SQL", "generic.database"],
    ["Storage", "generic.storage"],
    ["AKS", "azure.kubernetes-service"],
    ["Azure.Firewall", "azure.firewall"],
  ];

  it.each(spellings)("validate and merge warn about %s with a did-you-mean, check-fragment errors, merge leaves the text untouched", async (icon, exact) => {
    const diagram = { schemaVersion: 1, ...META, nodes: [node("a", icon)], groups: [], edges: [], assumptions: [], risks: [], openQuestions: [], securityNotes: [], costNotes: [] };
    let c = capture();
    expect(await main(["validate", write("d.json", diagram), "--cache-dir", cache])).toBe(0);
    expect(c.out).toContain("warning unknown-icon a");
    expect(c.out).toContain(`did you mean ${exact}?`);
    vi.restoreAllMocks();
    const r = await merge([frag({ nodes: [node("a", icon)] })]);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain("warning unknown-icon a");
    expect(r.text).toContain(`did you mean ${exact}?`);
    expect(JSON.parse(readFileSync(r.out, "utf8")).nodes[0].icon).toBe(icon);
    c = capture();
    const code = await main(["check-fragment", write("f.json", frag({ nodes: [node("a", icon, { note: "A note." })] })), "--cache-dir", cache]);
    expect(code).toBe(1);
    expect(c.out).toMatch(/error unknown-icon a/);
  });

  it("render still draws an alias, lists it in a one-line warning and does not call it missing", async () => {
    const diagram = { schemaVersion: 1, ...META, nodes: [node("a", "SQL"), node("b", "azure.firewall")], groups: [], edges: [{ id: "e", from: "a", to: "b" }], assumptions: [], risks: [], openQuestions: [], securityNotes: [], costNotes: [] };
    const out = join(base, `${n++} render out`);
    const c = capture();
    expect(await main(["render", write("d.json", diagram), "--out", out, "--formats", "png", "--cache-dir", cache])).toBe(0);
    expect(c.err).toContain("Warning: icon aliases used (prefer exact ids): SQL");
    expect(c.out).not.toMatch(/Missing icons/);
    expect(readdirSync(out)).toHaveLength(1);
  });
});
