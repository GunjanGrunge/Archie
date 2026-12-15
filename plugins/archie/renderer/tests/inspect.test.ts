import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.js";

let dir: string;
let n = 0;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ca inspect "));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

function capture() {
  const c = { out: "", err: "" };
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (c.out += a.join(" ") + "\n"));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  return c;
}
function file(content: string): string {
  const p = join(dir, `${n++}.json`);
  writeFileSync(p, content);
  return p;
}

const diagram = {
  schemaVersion: 1,
  title: "Retail bank platform",
  summary: "S",
  requirements: [],
  useCases: [],
  nodes: [
    { id: "net-users", label: "Users", icon: "generic.user", note: "n" },
    { id: "net-fw", label: "Azure Firewall", icon: "azure.firewall", note: "n" },
    { id: "app-api", label: "API", icon: "generic.api", note: "n" },
  ],
  groups: [
    { id: "tenant", label: "Tenant", provider: "azure", kind: "management-group", children: ["vnet-hub"] },
    { id: "vnet-hub", label: "Hub VNet", provider: "azure", kind: "vnet", children: ["net-fw", "app-api"] },
  ],
  edges: [
    { id: "e1", from: "net-users", to: "net-fw", label: "HTTPS 443" },
    { id: "e2", from: "net-fw", to: "app-api", label: "Inspected", style: "dashed" },
    { id: "e3", from: "app-api", to: "net-fw", label: "Replies" },
  ],
  assumptions: ["a1", "a2", "a3", "a4"],
  risks: ["r1"],
  openQuestions: [],
  securityNotes: ["s1", "s2"],
  costNotes: [],
};

describe("inspect", () => {
  it("prints title, counts, group tree, ungrouped nodes, edges and the text list summary", async () => {
    const c = capture();
    expect(await main(["inspect", file(JSON.stringify(diagram))])).toBe(0);
    expect(c.out).toMatch(/Retail bank platform/);
    expect(c.out).toMatch(/3 nodes, 2 groups, 3 edges/);
    expect(c.out).toMatch(/^management-group tenant "Tenant" \(azure\)$/m);
    expect(c.out).toMatch(/^ {2}vnet vnet-hub "Hub VNet" \(azure\)$/m);
    expect(c.out).toMatch(/^ {4}net-fw: Azure Firewall \[azure\.firewall\]$/m);
    expect(c.out).toMatch(/^ {4}app-api: API \[generic\.api\]$/m);
    expect(c.out).toMatch(/Ungrouped nodes/);
    expect(c.out).toMatch(/^ {2}net-users: Users \[generic\.user\]$/m);
    expect(c.out).toMatch(/^ {2}net-fw -> app-api : Inspected \[dashed\]$/m);
    expect(c.out).toMatch(/^ {2}net-users -> net-fw : HTTPS 443 \[solid\]$/m);
    expect(c.out).toMatch(/assumptions: 4/);
    expect(c.out).toMatch(/risks: 1/);
    expect(c.out).toMatch(/openQuestions: 0/);
    expect(c.out).toMatch(/securityNotes: 2/);
    expect(c.out).toMatch(/costNotes: 0/);
    expect(c.out).toContain("a3");
    expect(c.out).not.toContain("a4");
  });

  it("caps the edge list at --max-edges and says how many more", async () => {
    const c = capture();
    expect(await main(["inspect", file(JSON.stringify(diagram)), "--max-edges", "1"])).toBe(0);
    expect(c.out).toMatch(/\.\.\. 2 more/);
    expect(c.out).not.toMatch(/Replies/);
  });

  it("accepts a BOM and exits 2 on unreadable JSON, a missing file or a bad option", async () => {
    const c = capture();
    expect(await main(["inspect", file("﻿" + JSON.stringify(diagram))])).toBe(0);
    expect(await main(["inspect", file("{nope")])).toBe(2);
    expect(await main(["inspect", join(dir, "missing.json")])).toBe(2);
    expect(await main(["inspect", file(JSON.stringify(diagram)), "--max-edges", "x"])).toBe(2);
    expect(await main(["inspect"])).toBe(2);
    expect(c.err.length).toBeGreaterThan(0);
  });

  it("is listed in the help text", async () => {
    const c = capture();
    await main(["--help"]);
    expect(c.out).toMatch(/inspect <diagram\.json> \[--max-edges <n>\]/);
  });
});
