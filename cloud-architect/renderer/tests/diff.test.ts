import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.js";

const base = {
  schemaVersion: 1,
  title: "T",
  summary: "S",
  requirements: ["R1"],
  useCases: ["U1"],
  nodes: [
    { id: "app-db", label: "DB", icon: "generic.database" },
    { id: "net-fw", label: "Firewall", icon: "generic.security" },
  ],
  groups: [{ id: "net-hub", label: "Hub", provider: "azure", kind: "vnet", children: ["net-fw"] }],
  edges: [{ id: "e12", from: "net-fw", to: "app-db", label: "SQL" }],
  assumptions: ["A1"],
  risks: [],
  openQuestions: [],
  securityNotes: [],
  costNotes: [],
};

let dir: string;
let n = 0;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), "ca diff ü "))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

function file(value: unknown | string): string {
  const p = join(dir, `d${n++}.json`);
  writeFileSync(p, typeof value === "string" ? value : JSON.stringify(value));
  return p;
}
async function run(args: string[]) {
  const c = { out: "", err: "" };
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (c.out += a.join(" ") + "\n"));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  const code = await main(args);
  return { code, out: c.out.trim().split("\n").filter(Boolean), err: c.err };
}

describe("diff command", () => {
  it("reports no differences for identical files", async () => {
    const r = await run(["diff", file(base), file(base)]);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["No differences."]);
  });

  it("prints added, removed and changed ids, one line each, exit 0", async () => {
    const next = structuredClone(base) as typeof base & Record<string, unknown>;
    next.nodes = [{ id: "net-fw", label: "Azure Firewall", icon: "generic.security" }, { id: "app-new", label: "New", icon: "generic.server" }];
    next.groups = [{ id: "net-hub", label: "Hub VNet", provider: "azure", kind: "vnet", children: ["net-fw", "app-new"] }];
    next.edges = [{ id: "e99", from: "net-fw", to: "app-new", label: "x" }];
    next.risks = ["A new risk"];
    next.assumptions = [];
    next.title = "T2";
    const r = await run(["diff", file(base), file(next)]);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(
      expect.arrayContaining([
        "+ node app-new",
        "- node app-db",
        '~ node net-fw label: "Firewall" -> "Azure Firewall"',
        '~ group net-hub label: "Hub" -> "Hub VNet"',
        '~ group net-hub children: 1 -> 2 items, first difference at [1]: undefined -> "app-new"',
        "+ edge e99",
        "- edge e12",
        '~ title: "T" -> "T2"',
        "+ risks: A new risk",
        "- assumptions: A1",
      ]),
    );
    expect(r.out.length).toBe(10);
  });

  it("quotes ids with whitespace, reports list order changes, truncates long values and accepts a BOM", async () => {
    const a = structuredClone(base) as Record<string, unknown>;
    const b = structuredClone(base) as Record<string, unknown>;
    a.assumptions = ["x", "y"];
    b.assumptions = ["y", "x"];
    (b.nodes as unknown[]).push({ id: "my node", label: "L".repeat(200), icon: "generic.server" });
    const bomFile = file("\uFEFF" + JSON.stringify(b));
    const r = await run(["diff", file(a), bomFile]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('+ node "my node"');
    expect(r.out).toContain("~ assumptions: order changed");
    const c = structuredClone(base) as typeof base;
    c.nodes[0].label = "M".repeat(200);
    const long = (await run(["diff", file(base), file(c)])).out.find((l) => l.startsWith("~ node app-db label"))!;
    expect(long.length).toBeLessThan(140);
    expect(long).toContain("...");
  });

  it("returns 2 for unreadable or invalid JSON and for wrong usage", async () => {
    expect((await run(["diff", file(base), join(dir, "missing.json")])).code).toBe(2);
    expect((await run(["diff", file(base), file("{not json")])).code).toBe(2);
    expect((await run(["diff", file(base)])).code).toBe(2);
  });
});
