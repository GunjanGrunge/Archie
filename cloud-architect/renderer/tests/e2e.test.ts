import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main, runCli, slugify } from "../src/cli.js";
import { iconIdsOf, writeStubIconCache } from "./helpers/stub-icons.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, "fixtures", "azure-landing-zone.json");
const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));

let base: string; // temp folder whose path contains spaces and non-ASCII characters
let cache: string; // stub icon cache covering every fixture icon
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ca e2e Größe "));
  cache = join(base, "icon cache");
  writeStubIconCache(cache, iconIdsOf(fixture));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

interface Captured {
  out: string;
  err: string;
}
function capture(): Captured {
  const c: Captured = { out: "", err: "" };
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (c.out += a.join(" ") + "\n"));
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (c.err += a.join(" ") + "\n"));
  return c;
}

let n = 0;
function freshDir(name: string): string {
  return join(base, `${n++} ${name}`);
}
function writeDiagram(name: string, d: unknown): string {
  const dir = freshDir("in");
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, typeof d === "string" ? d : JSON.stringify(d));
  return p;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("render", () => {
  it(
    "writes png, jpeg, html and pptx named after the title into a new folder with spaces, and no svg",
    async () => {
      const out = join(freshDir("out dir"), "nested ü", "deeper");
      const c = capture();
      const t0 = Date.now();
      const code = await main(["render", FIXTURE, "--formats", "png,jpeg,html,pptx", "--out", out, "--cache-dir", cache]);
      const ms = Date.now() - t0;
      expect(code, c.err).toBe(0);
      expect(readdirSync(out).sort()).toEqual([
        "contoso-azure-landing-zone.html",
        "contoso-azure-landing-zone.jpeg",
        "contoso-azure-landing-zone.png",
        "contoso-azure-landing-zone.pptx",
      ]);
      const file = (ext: string) => readFileSync(join(out, `contoso-azure-landing-zone.${ext}`));
      for (const ext of ["png", "jpeg", "html", "pptx"]) expect(file(ext).length).toBeGreaterThan(1000);
      expect(file("png").subarray(0, 4).toString("hex")).toBe("89504e47");
      expect(file("jpeg").subarray(0, 3).toString("hex")).toBe("ffd8ff");
      expect(file("pptx").subarray(0, 2).toString("latin1")).toBe("PK");
      expect(file("html").toString("utf8")).toContain("Contoso Azure Landing Zone");
      // The files written are printed, and there were no missing icons.
      for (const ext of ["png", "jpeg", "html", "pptx"]) expect(c.out).toContain(`contoso-azure-landing-zone.${ext}`);
      expect(c.out + c.err).not.toMatch(/missing icon/i);
      expect(ms).toBeLessThan(15000);
    },
    30000,
  );

  it("defaults to all four formats and creates --out when missing", async () => {
    const d = { ...fixture, title: "Small one", nodes: fixture.nodes.slice(0, 2), groups: [], edges: [] };
    const file = writeDiagram("small.json", d);
    const out = freshDir("default formats");
    capture();
    expect(await main(["render", file, "--out", out, "--cache-dir", cache])).toBe(0);
    expect(readdirSync(out).sort()).toEqual(["small-one.html", "small-one.jpeg", "small-one.png", "small-one.pptx"]);
    expect(statSync(join(out, "small-one.png")).size).toBeGreaterThan(0);
  }, 30000);

  it("accepts jpg for jpeg and writes each format once", async () => {
    const d = { ...fixture, title: "Jpg alias", nodes: fixture.nodes.slice(0, 2), groups: [], edges: [] };
    const out = freshDir("jpg alias");
    capture();
    expect(await main(["render", writeDiagram("j.json", d), "--formats", "jpg,png,jpeg", "--out", out, "--cache-dir", cache])).toBe(0);
    expect(readdirSync(out).sort()).toEqual(["jpg-alias.jpeg", "jpg-alias.png"]);
  }, 30000);

  it("refuses an --out that is a file before rendering anything", async () => {
    const dir = freshDir("out is file");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "taken.txt");
    writeFileSync(file, "keep me");
    const c = capture();
    const t0 = Date.now();
    expect(await main(["render", FIXTURE, "--out", file, "--cache-dir", cache])).toBe(2);
    expect(Date.now() - t0).toBeLessThan(500); // failed before layout and export
    expect(c.err.trim().split("\n")).toHaveLength(1);
    expect(c.err).toContain("is a file");
    expect(readFileSync(file, "utf8")).toBe("keep me");
  });

  it("refuses an --out folder below a file before rendering anything", async () => {
    const dir = freshDir("out under file");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "taken.txt");
    writeFileSync(file, "keep me");
    const c = capture();
    const t0 = Date.now();
    expect(await main(["render", FIXTURE, "--out", join(file, "sub", "deeper"), "--cache-dir", cache])).toBe(2);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(c.err.trim().split("\n")).toHaveLength(1);
    expect(c.err).toContain("is a file");
    expect(readFileSync(file, "utf8")).toBe("keep me");
  });

  it("writes only the requested formats", async () => {
    const d = { ...fixture, title: "Only PNG", nodes: fixture.nodes.slice(0, 2), groups: [], edges: [] };
    const out = freshDir("png only");
    capture();
    expect(await main(["render", writeDiagram("p.json", d), "--formats", "png", "--out", out, "--cache-dir", cache])).toBe(0);
    expect(readdirSync(out)).toEqual(["only-png.png"]);
  }, 30000);

  it("exits 0 and lists icons that are not in the catalog", async () => {
    const d = {
      ...fixture,
      title: "Missing icons",
      nodes: [
        { id: "a", label: "A", icon: "azure.firewall" },
        { id: "b", label: "B", icon: "azure.not-a-real-service" },
      ],
      groups: [],
      edges: [{ id: "e1", from: "a", to: "b" }],
    };
    const out = freshDir("missing");
    const c = capture();
    expect(await main(["render", writeDiagram("m.json", d), "--formats", "png", "--out", out, "--cache-dir", cache])).toBe(0);
    expect(c.out + c.err).toMatch(/missing icon/i);
    expect(c.out + c.err).toContain("azure.not-a-real-service");
    expect(existsSync(join(out, "missing-icons.png"))).toBe(true);
  }, 30000);

  it("rejects an unknown format with the list of valid ones and writes nothing", async () => {
    const out = freshDir("bad format");
    const c = capture();
    const code = await main(["render", FIXTURE, "--formats", "png,gif", "--out", out, "--cache-dir", cache]);
    expect(code).not.toBe(0);
    expect(c.err).toContain("gif");
    for (const f of ["png", "jpeg", "html", "pptx"]) expect(c.err).toContain(f);
    expect(existsSync(out)).toBe(false);
  });

  it("prints the setup-icons message, not a stack trace, when there is no cache and the download fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    const out = freshDir("no cache out");
    const c = capture();
    const code = await main(["render", FIXTURE, "--out", out, "--cache-dir", freshDir("empty cache")]);
    expect(code).toBe(3);
    expect(c.err).toContain("setup-icons");
    expect(c.err).toMatch(/Could not download/);
    expect(c.out + c.err).not.toMatch(/\n\s+at /);
    expect(existsSync(out)).toBe(false);
  });

  it("refuses an invalid diagram and lists the issues", async () => {
    const d = { ...fixture, edges: [...fixture.edges, { id: "e-dangling", from: "firewall", to: "nowhere" }] };
    const out = freshDir("invalid");
    const c = capture();
    expect(await main(["render", writeDiagram("bad.json", d), "--out", out, "--cache-dir", cache])).toBe(1);
    expect(c.out + c.err).toContain("e-dangling");
    expect(existsSync(out)).toBe(false);
  });

  it("reports unreadable input in one line with exit 2", async () => {
    for (const file of [writeDiagram("broken.json", "{ not json"), join(base, "does not exist.json")]) {
      const c = capture();
      expect(await main(["render", file, "--out", freshDir("x"), "--cache-dir", cache])).toBe(2);
      expect(c.err.trim().split("\n")).toHaveLength(1);
      expect(c.err).toContain(file);
      vi.restoreAllMocks();
    }
  });

  it("requires a diagram path and --out", async () => {
    capture();
    expect(await main(["render"])).toBe(2);
    expect(await main(["render", FIXTURE])).toBe(2);
  });
});

describe("validate", () => {
  it("accepts the landing zone fixture", async () => {
    const c = capture();
    expect(await main(["validate", FIXTURE, "--cache-dir", cache])).toBe(0);
    expect(c.out).toMatch(/valid/i);
  });

  it("exits 1 and names a dangling edge as `severity code ref message`", async () => {
    const d = { ...fixture, edges: [...fixture.edges, { id: "e-dangling", from: "firewall", to: "nowhere" }] };
    const c = capture();
    expect(await main(["validate", writeDiagram("dangling.json", d), "--cache-dir", cache])).toBe(1);
    const line = (c.out + c.err).split("\n").find((l) => l.includes("e-dangling"));
    expect(line).toBeDefined();
    expect(line).toMatch(/^error dangling-edge nowhere /);
  });

  it("prints unknown icons as warnings and still exits 0", async () => {
    const d = { ...fixture, nodes: [...fixture.nodes, { id: "odd", label: "Odd", icon: "azure.nope" }] };
    const c = capture();
    expect(await main(["validate", writeDiagram("warn.json", d), "--cache-dir", cache])).toBe(0);
    expect(c.out + c.err).toMatch(/^warning unknown-icon odd /m);
  });

  it("does not report icons as unknown when no icon packs are installed", async () => {
    const c = capture();
    expect(await main(["validate", FIXTURE, "--cache-dir", freshDir("no packs")])).toBe(0);
    expect(c.out + c.err).not.toMatch(/unknown-icon/);
    expect(c.out + c.err).toMatch(/setup-icons/);
  });

  it("reports invalid JSON with exit 2", async () => {
    const c = capture();
    expect(await main(["validate", writeDiagram("broken.json", "[1,")])).toBe(2);
    expect(c.err.trim().split("\n")).toHaveLength(1);
  });
});

describe("slugify", () => {
  it("derives file names from titles", () => {
    expect(slugify("Contoso Azure Landing Zone")).toBe("contoso-azure-landing-zone");
    expect(slugify("  Hub & Spoke: v2 (draft)!  ")).toBe("hub-spoke-v2-draft");
    expect(slugify("Ünïcödé Café")).toBe("ünïcödé-café");
    expect(slugify("日本 ネットワーク 構成")).toBe("日本-ネットワーク-構成");
    expect(slugify("***")).toBe("diagram");
    expect(slugify("")).toBe("diagram");
    expect(slugify("a/b\\c:d")).toBe("a-b-c-d");
  });
});

describe("runCli", () => {
  it("prints only the message of an unexpected error and returns 1", async () => {
    const c = capture();
    vi.stubEnv("CLOUD_ARCHITECT_DEBUG", "");
    const code = await runCli(["x"], async () => {
      throw new Error("boom happened");
    });
    expect(code).toBe(1);
    expect(c.err).toContain("boom happened");
    expect(c.err).not.toMatch(/\n\s+at /);
    vi.unstubAllEnvs();
  });

  it("prints the stack when CLOUD_ARCHITECT_DEBUG is set", async () => {
    const c = capture();
    vi.stubEnv("CLOUD_ARCHITECT_DEBUG", "1");
    expect(
      await runCli(["x"], async () => {
        throw new Error("boom happened");
      }),
    ).toBe(1);
    expect(c.err).toMatch(/\n\s+at /);
    expect(c.err).toMatch(/^Error: boom happened\n/); // the stack already names the error: printed once
    expect(c.err).not.toContain("Error: Error:");
    vi.unstubAllEnvs();
  });

  it("passes the exit code of main through", async () => {
    capture();
    expect(await runCli(["--help"])).toBe(0);
  });
});

const REAL_CACHE = fileURLToPath(
  new URL("../../../.superpowers/sdd/2026-12-09-solution-architecture-plugin/icon-cache", import.meta.url),
);

describe.skipIf(!existsSync(REAL_CACHE))("landing zone fixture against the real icon packs", () => {
  it("validates with no unknown icons", async () => {
    const c = capture();
    expect(await main(["validate", FIXTURE, "--cache-dir", REAL_CACHE])).toBe(0);
    expect(c.out + c.err).not.toMatch(/unknown-icon|warning/);
  });

  it("uses the key icon only for Key Vaults and the dedicated Entra Connect Sync icon", () => {
    const keyIcons = ["azure.key-vault", "azure.subscription", "azure.user-subscription"];
    for (const n of fixture.nodes as { id: string; label: string; icon: string }[]) {
      if (keyIcons.includes(n.icon)) expect(n.icon === "azure.key-vault" && /Key Vault/.test(n.label), n.id).toBe(true);
    }
    expect(fixture.nodes.find((n: { id: string }) => n.id === "entra-connect").icon).toBe("azure.entra-connect-sync");
  });
});
