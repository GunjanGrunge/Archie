import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    expect(lines(c.out)).toEqual(["generic.internet", "generic.user"]);
    const d = capture();
    expect(await main(["list-icons", "--provider", "onprem", "--cache-dir", cache])).toBe(0);
    expect(lines(d.out)).toEqual(["onprem.datacenter"]);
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

  it("rejects --limit that is not a positive integer", async () => {
    const c = capture();
    expect(await main(["list-icons", "--provider", "azure", "--limit", "0", "--cache-dir", cache])).toBe(2);
    expect(c.err).toMatch(/--limit/);
  });

  it("exits 2 with a one-line message listing valid providers for an unknown or missing provider", async () => {
    let c = capture();
    expect(await main(["list-icons", "--provider", "oracle", "--cache-dir", cache])).toBe(2);
    expect(c.err).toMatch(/azure, aws, gcp, onprem, generic/);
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

  it("produces a file that `validate` accepts", async () => {
    const r = await merge([frag({ nodes: [node("a"), node("b")], edges: [{ id: "e", from: "a", to: "b" }] })]);
    expect(r.code, r.text).toBe(0);
    vi.restoreAllMocks();
    const c = capture();
    expect(await main(["validate", r.out, "--cache-dir", cache])).toBe(0);
    expect(c.out).toMatch(/valid/);
  });
});
