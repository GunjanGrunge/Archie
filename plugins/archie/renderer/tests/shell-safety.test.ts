import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.js";
import { writeStubIconCache } from "./helpers/stub-icons.js";

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, "..", "..");
const read = (...p: string[]) => readFileSync(join(plugin, ...p), "utf8");

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ca shell "));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

async function slugFile(content: string | Buffer): Promise<{ code: number; out: string; err: string }> {
  const file = join(dir, ".slug-input.txt");
  writeFileSync(file, content);
  let out = "";
  let err = "";
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (out += a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (err += a.join(" ")));
  const code = await main(["slug", "--file", file]);
  return { code, out, err };
}

describe("slug --file", () => {
  it("reads the title from the first line, with or without a BOM and CRLF", async () => {
    expect((await slugFile("Contoso Landing Zone\n")).out).toBe("contoso-landing-zone");
    expect((await slugFile("﻿Contoso Landing Zone\r\nsecond line ignored")).out).toBe("contoso-landing-zone");
  });

  it("leaves shell syntax inert: it is only text", async () => {
    const r = await slugFile("$(touch pwned) `id` \"; rm -rf / #\n");
    expect(r.code).toBe(0);
    expect(r.out).toBe("touch-pwned-id-rm-rf");
    expect(readdirSync(dir).includes("pwned")).toBe(false);
  });

  it("handles non-ASCII and empty files like the folder slug does", async () => {
    expect((await slugFile("Überprüfung der Daten\n")).out).toBe("berpr-fung-der-daten");
    expect((await slugFile("日本語\n")).out).toBe("diagram");
    expect((await slugFile("")).out).toBe("diagram");
    expect((await slugFile("﻿\n\n")).out).toBe("diagram");
  });

  it("reads at most 1 KB: a long title is cut, never an error", async () => {
    const r = await slugFile("word ".repeat(2000));
    expect(r.code).toBe(0);
    expect(r.out.length).toBeLessThanOrEqual(60);
    // text after the first kilobyte does not matter
    const r2 = await slugFile("a".repeat(1100) + "\n");
    expect(r2.out).toBe("a".repeat(60));
    const r3 = await slugFile("x".repeat(1024) + "yyyy");
    expect(r3.out).toBe("x".repeat(60));
  });

  it("exits 2 for a missing file or a mix of --file and a title; the plain form still works", async () => {
    const err: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(a.join(" ")));
    expect(await main(["slug", "--file", join(dir, "missing.txt")])).toBe(2);
    expect(err.join("\n")).toMatch(/file not found/);
    expect(await main(["slug", "--file", join(dir, ".slug-input.txt"), "Title"])).toBe(2);
    let out = "";
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (out += a.join(" ")));
    expect(await main(["slug", "Contoso Landing Zone"])).toBe(0);
    expect(out).toBe("contoso-landing-zone");
  });
});

describe("skills and agents keep user-derived text off the command line", () => {
  const files = ["skills/architect/SKILL.md", "skills/architect/reference.md", "skills/export-diagram/SKILL.md"];
  const agents = readdirSync(join(plugin, "agents")).map((f) => `agents/${f}`);

  it("no skill or reference text shows the double-quoted title form of slug", () => {
    for (const f of [...files, ...agents]) {
      const t = read(...f.split("/"));
      expect(t, f).not.toMatch(/slug\s+"/);
      expect(t, f).not.toMatch(/slug\s+<title>/);
    }
    for (const f of ["skills/architect/SKILL.md", "skills/export-diagram/SKILL.md"]) {
      expect(read(...f.split("/")), f).toContain('slug --file ".slug-input.txt"');
    }
  });

  it("tells the lead to write the title with the Write tool, not the shell, and not to delete the file", () => {
    const t = read("skills/architect/SKILL.md");
    expect(t).toMatch(/\.slug-input\.txt[^\n]*Write tool \(never through the shell\)/);
    expect(t).toMatch(/do not delete it/);
  });

  it("every list-icons --query example uses single quotes or a bare safe word", () => {
    for (const f of [...files, ...agents]) {
      const t = read(...f.split("/"));
      for (const m of t.matchAll(/--query\s+(\S[^\n`]*)/g)) {
        const arg = m[1].trim();
        if (/^['(<]*[<(]/.test(arg)) continue; // a placeholder in prose
        expect(arg, `${f}: ${m[0]}`).toMatch(/^('[A-Za-z0-9 -]+'|[A-Za-z0-9-]+)(\s|$|\)|,|\.)/);
        expect(arg, `${f}: ${m[0]}`).not.toMatch(/^"/);
      }
    }
  });

  it("states the query rule: single quotes, letters, digits, spaces and hyphens only", () => {
    expect(read("skills/architect/SKILL.md")).toMatch(/single-quote the query[^\n]*letters, digits, spaces and hyphens/);
    for (const a of ["network-topology", "identity-security", "compute-data"]) {
      expect(read("agents", `${a}.md`), a).toMatch(/Single-quote the query and use only letters, digits, spaces and hyphens/);
    }
  });

  it("no double-quoted user-derived placeholder is run through the shell in the skills", () => {
    for (const f of files) {
      const t = read(...f.split("/"));
      expect(t, f).not.toMatch(/"<title>"/);
      expect(t, f).not.toMatch(/"<label>"/);
    }
  });
});

describe("list-icons ranking", () => {
  let cache: string;
  beforeAll(() => {
    cache = join(dir, "cache");
    mkdirSync(cache, { recursive: true });
    writeStubIconCache(cache, [
      "azure.central-service-instance-for-sap",
      "azure.my-entra-sync",
      "azure.entra-id-protection",
      "azure.entra-connect",
      "azure.entra",
      "azure.application-gateway",
      "azure.vm-gateway",
    ]);
  });

  async function list(...args: string[]) {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const code = await main(["list-icons", "--provider", "azure", ...args, "--cache-dir", cache]);
    return { code, out };
  }

  it("lists the exact id, then word matches, then other substrings; ID order within each rank", async () => {
    const r = await list("--query", "entra");
    expect(r.code).toBe(0);
    expect(r.out).toEqual([
      "azure.entra",
      "azure.entra-connect",
      "azure.entra-id-protection",
      "azure.my-entra-sync",
      "azure.central-service-instance-for-sap",
    ]);
  });

  it("word starts count as word matches; several words must all match", async () => {
    const r = await list("--query", "gate");
    expect(r.out.slice(0, 2)).toEqual(["azure.application-gateway", "azure.vm-gateway"]);
    const both = await list("--query", "application gateway");
    expect(both.out).toEqual(["azure.application-gateway"]);
  });

  it("without a query the order is the ID order", async () => {
    const r = await list();
    expect(r.out).toEqual([...r.out].sort());
  });
});
