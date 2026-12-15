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
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void (out += a.join(" ") + "\n"));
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

describe("merge duplicate-edge-endpoints warning", () => {
  const e = (id: string, from: string, to: string, label: string) => ({ id, from, to, label });
  const a = frag({ nodes: [node("net-fw")], edges: [e("net-e-1", "net-fw", "app-api", "HTTPS 443")] });
  const b = frag({ nodes: [node("app-api")], edges: [e("app-e-1", "net-fw", "app-api", "Inspected traffic")] });

  it("warns on stderr, exits 0 and still writes the file", async () => {
    const r = await merge(undefined, a, b);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/warning duplicate-edge-endpoints net-fw -> app-api: net-e-1, app-e-1/);
    expect(existsSync(r.target)).toBe(true);
  });

  it("does not warn for opposite directions or unique pairs", async () => {
    const c = frag({ edges: [e("app-e-2", "app-api", "net-fw", "Replies")] });
    const r = await merge(undefined, a, frag({ nodes: [node("app-api")] }), c);
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/duplicate-edge-endpoints/);
  });
});

describe("skeleton group hints on knownNodes", () => {
  const sk = (knownNodes: unknown[]) => ({ groups: [group("tenant", ["vnet-hub"]), group("vnet-hub", [])], knownNodes });
  const fragmentFile = (children: string[]) =>
    w("frag.json", frag({ nodes: [{ ...node("net-fw"), note: "n" }], groups: [group("tenant", ["vnet-hub"]), group("vnet-hub", children)] }));
  async function check(skel: unknown, fragPath: string) {
    let out = "";
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (out += a.join(" ") + "\n"));
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (out += a.join(" ") + "\n"));
    const code = await main(["check-fragment", fragPath, "--skeleton", w("skeleton.json", skel), "--prefix", "net-", "--cache-dir", cache]);
    return { code, out };
  }

  it("accepts a valid group hint and stays quiet when the node is a child of that group", async () => {
    const r = await check(sk([{ id: "net-fw", label: "FW", group: "vnet-hub" }]), fragmentFile(["net-fw"]));
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/known-node-group-mismatch/);
  });

  it("warns known-node-group-mismatch (not an error) when the node is not listed in that group", async () => {
    const r = await check(sk([{ id: "net-fw", label: "FW", group: "vnet-hub" }]), fragmentFile([]));
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/warning known-node-group-mismatch net-fw /);
  });

  it("accepts the node in a group of the fragment that is nested below the hinted group (a subnet)", async () => {
    const nested = w("frag.json", frag({
      nodes: [{ ...node("net-fw"), note: "n" }],
      groups: [group("tenant", ["vnet-hub"]), group("vnet-hub", ["net-snet"]), group("net-snet", ["net-fw"])],
    }));
    const r = await check(sk([{ id: "net-fw", label: "FW", group: "vnet-hub" }]), nested);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/known-node-group-mismatch/);
  });

  it("a hint that is not a skeleton group id is a skeleton format error (check-fragment and merge)", async () => {
    const bad = sk([{ id: "net-fw", label: "FW", group: "vnet-nope" }]);
    const r = await check(bad, fragmentFile(["net-fw"]));
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/group "vnet-nope"/);
    const m = await merge(bad, network);
    expect(m.code).toBe(2);
  });

  it("a non-string group hint is a skeleton format error", async () => {
    expect((await check(sk([{ id: "net-fw", group: 5 }]), fragmentFile(["net-fw"]))).code).toBe(2);
  });

  it("known nodes without a hint keep working", async () => {
    const r = await check(sk([{ id: "net-fw", label: "FW" }, "app-other-owner"]), fragmentFile([]));
    expect(r.code, r.out).toBe(0);
  });
});

describe("check-fragment node budget", () => {
  async function checkCount(count: number) {
    const nodes = Array.from({ length: count }, (_, i) => ({ ...node(`app-n${i}`), note: "n" }));
    const p = w("big.json", frag({ nodes }));
    let out = "";
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (out += a.join(" ") + "\n"));
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (out += a.join(" ") + "\n"));
    const code = await main(["check-fragment", p, "--prefix", "app-", "--cache-dir", cache]);
    return { code, out };
  }

  it("warns node-budget <count> (not an error) above 18 nodes", async () => {
    const r = await checkCount(20);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/warning node-budget 20 /);
  });

  it("stays quiet at exactly 18 nodes", async () => {
    const r = await checkCount(18);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/node-budget/);
  });
});

describe("Wiring: hints in assumptions", () => {
  it("a fragment with a Wiring: assumption is valid, and the composer's edge between existing nodes merges", async () => {
    const hinted = frag({
      nodes: [node("app-api")],
      assumptions: ["Wiring: app-api -> net-fw (inspected inbound traffic)"],
    });
    const wiring = frag({ edges: [{ id: "wire-e-fw-api", from: "net-fw", to: "app-api", label: "HTTPS 443 (inspected)" }] });
    const r = await merge(skeleton, network, hinted, wiring);
    expect(r.code, r.out).toBe(0);
  });
});
