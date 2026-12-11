import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

let dir: string;
let cache: string;
let n = 0;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ca mskel "));
  cache = join(dir, "cache");
  writeStubIconCache(cache, []);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const group = (id: string, children: string[]) => ({ id, label: id, provider: "azure", kind: "vnet", children });
const frag = (o: Record<string, unknown[]>) => ({ nodes: [], groups: [], edges: [], assumptions: [], risks: [], openQuestions: [], securityNotes: [], costNotes: [], ...o });
const node = (id: string) => ({ id, label: id, icon: "generic.server" });

const skeleton = {
  groups: [group("tenant", ["sub-app", "sub-dr"]), group("sub-app", []), group("sub-dr", ["vnet-dr"]), group("vnet-dr", [])],
  knownNodes: [{ id: "net-fw", label: "Firewall" }, { id: "app-api", label: "API" }],
};
const network = frag({ nodes: [node("net-fw")], groups: [group("tenant", ["sub-app", "sub-dr"]), group("sub-app", []), group("sub-dr", ["vnet-dr"]), group("vnet-dr", [])] });
const networkNoDr = frag({ nodes: [node("net-fw")], groups: [group("tenant", ["sub-app"]), group("sub-app", [])] });
const compute = frag({ nodes: [node("app-api")], groups: [group("vnet-dr", ["app-api"])] });

function w(name: string, v: unknown) {
  const p = join(dir, `${n++}-${name}`);
  writeFileSync(p, JSON.stringify(v));
  return p;
}
async function merge(skel: unknown | undefined, ...frags: unknown[]) {
  let out = "";
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (out += a.join(" ") + "\n"));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (out += a.join(" ") + "\n"));
  const target = join(dir, `${n++}-diagram.json`);
  const meta = w("meta.json", { title: "T", summary: "S", requirements: [], useCases: [] });
  const code = await main([
    "merge", "--out", target, "--meta", meta, ...(skel ? ["--skeleton", w("skeleton.json", skel)] : []),
    ...frags.map((f) => w("f.json", f)), "--cache-dir", cache,
  ]);
  return { code, out, target };
}

describe("merge --skeleton", () => {
  it("passes when every skeleton group, nesting and known node is present", async () => {
    const r = await merge(skeleton, network, compute);
    expect(r.code, r.out).toBe(0);
    expect(existsSync(r.target)).toBe(true);
  });

  it("without --skeleton the same incomplete merge still passes (vnet-dr floats free)", async () => {
    expect((await merge(undefined, networkNoDr, compute)).code).toBe(0);
  });

  it("fails with skeleton-group-missing and skeleton-nesting-missing when network-topology lacks sub-dr", async () => {
    const r = await merge(skeleton, networkNoDr, compute);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/error skeleton-group-missing sub-dr /);
    expect(r.out).toMatch(/error skeleton-nesting-missing tenant -> sub-dr /);
    expect(r.out).toMatch(/Nothing was written/);
    expect(existsSync(r.target)).toBe(false);
  });

  it("fails on a nesting that is missing although the groups exist", async () => {
    const flat = frag({ nodes: [node("net-fw")], groups: [group("tenant", ["sub-app"]), group("sub-app", []), group("sub-dr", []), group("vnet-dr", [])] });
    const r = await merge(skeleton, flat, compute);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/error skeleton-nesting-missing tenant -> sub-dr /);
    expect(r.out).toMatch(/error skeleton-nesting-missing sub-dr -> vnet-dr /);
    expect(r.out).not.toMatch(/skeleton-group-missing/);
  });

  it("fails on a missing known node, passes after the fragment is fixed", async () => {
    const r = await merge(skeleton, network, frag({ groups: [group("vnet-dr", [])] }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/error skeleton-node-missing app-api /);
    expect((await merge(skeleton, network, compute)).code).toBe(0);
  });

  it("an unreadable skeleton is a usage error", async () => {
    const r = await merge({ nope: true }, network);
    expect(r.code).toBe(2);
  });
});
