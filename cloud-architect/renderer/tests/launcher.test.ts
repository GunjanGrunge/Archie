import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = join(here, "..");
const LAUNCHER = join(rendererRoot, "bin", "cloud-architect.mjs");
const posix = process.platform !== "win32";

let base: string; // temp folder with spaces and non-ASCII characters
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ca launcher Größe "));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
/** A renderer folder (launcher copied into bin/, package.json with ESM) with no dist and no node_modules. */
function fakeRenderer(): string {
  const root = join(base, `${n++} rendérer dir`);
  mkdirSync(join(root, "bin"), { recursive: true });
  copyFileSync(LAUNCHER, join(root, "bin", "cloud-architect.mjs"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fake", type: "module" }));
  return root;
}
const STUB_CLI = `export async function runCli(argv) { console.log(JSON.stringify(argv)); return 7; }\n`;
function stubDist(root: string): void {
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist", "cli.js"), STUB_CLI);
  mkdirSync(join(root, "node_modules"), { recursive: true });
}
function run(root: string, args: string[], env: Record<string, string>): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [join(root, "bin", "cloud-architect.mjs"), ...args], {
    encoding: "utf8",
    env: { ...env, HOME: base, USERPROFILE: base },
  });
}

describe("launcher with the real build", () => {
  beforeAll(() => {
    // Always rebuild so dist matches the sources (offline: only tsc and a file copy).
    const r = spawnSync("npm", ["run", "build"], { cwd: rendererRoot, encoding: "utf8", shell: !posix });
    if (r.status !== 0) throw new Error(`npm run build failed:\n${r.stdout}\n${r.stderr}`);
  }, 180_000);

  it("--help prints the command list, including list-icons and merge, and exits 0", () => {
    const r = spawnSync(process.execPath, [LAUNCHER, "--help"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    for (const c of ["render", "validate", "setup-icons", "list-icons", "merge"]) expect(r.stdout).toContain(c);
  });

  it("forwards the exit code of the CLI (unknown command is 2)", () => {
    const r = spawnSync(process.execPath, [LAUNCHER, "no-such-command"], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Unknown command");
  });
});

describe("launcher in an installed renderer folder with spaces", () => {
  it("forwards arguments and the exit code without running npm", () => {
    const root = fakeRenderer();
    stubDist(root);
    const r = run(root, ["validate", "my file.json", "--x=ü"], { PATH: "" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(7);
    expect(JSON.parse(r.stdout)).toEqual(["validate", "my file.json", "--x=ü"]);
  });
});

describe("launcher first-run setup", () => {
  it("fails with exit 4 and a one-line message naming npm when npm cannot be run", () => {
    const root = fakeRenderer();
    const emptyBin = join(base, `${n++} empty bin`);
    mkdirSync(emptyBin);
    const r = run(root, ["--help"], { PATH: emptyBin });
    expect(r.status).toBe(4);
    expect(r.stdout + r.stderr).toContain("first run setup");
    const message = r.stderr.trim().split("\n").filter((l) => l.includes("npm"));
    expect(message.length).toBeGreaterThan(0);
    expect(r.stderr).toMatch(/npm (ci|install)/);
    expect(existsSync(join(root, "dist"))).toBe(false);
  });

  /** A fake `npm` on PATH that logs its arguments and creates node_modules / dist/cli.js like the real one would. */
  function fakeNpm(failBuild = false): { env: Record<string, string>; log: string } {
    const bin = join(base, `${n++} fake bin`);
    mkdirSync(bin);
    const log = join(bin, "calls.log");
    const script = [
      "#!/bin/sh",
      `echo "$*" >> "${log}"`,
      'case "$1" in',
      "  ci|install) mkdir -p node_modules ;;",
      failBuild
        ? "  run) exit 1 ;;"
        : `  run) mkdir -p dist && printf '%s\\n' 'export async function runCli(argv) { console.log("built " + argv.join(",")); return 0; }' > dist/cli.js ;;`,
      "esac",
      "",
    ].join("\n");
    writeFileSync(join(bin, "npm"), script);
    chmodSync(join(bin, "npm"), 0o755);
    return { env: { PATH: `${bin}:/usr/bin:/bin` }, log };
  }

  it.runIf(posix)("runs npm install (no lockfile) then npm run build, announces it, then forwards the arguments", () => {
    const root = fakeRenderer();
    const { env, log } = fakeNpm();
    const r = run(root, ["list-icons", "--provider", "azure"], env);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("cloud-architect: first run setup (installing and building the renderer)...");
    expect(r.stdout).toContain("built list-icons,--provider,azure");
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["install", "run build"]);
  });

  it.runIf(posix)("prefers npm ci when a lockfile exists", () => {
    const root = fakeRenderer();
    writeFileSync(join(root, "package-lock.json"), "{}");
    const { env, log } = fakeNpm();
    const r = run(root, ["x"], env);
    expect(r.status).toBe(0);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["ci", "run build"]);
  });

  it.runIf(posix)("builds only when node_modules is present but dist is missing", () => {
    const root = fakeRenderer();
    mkdirSync(join(root, "node_modules"));
    const { env, log } = fakeNpm();
    expect(run(root, ["x"], env).status).toBe(0);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["run build"]);
  });

  it.runIf(posix)("exits 4 with a one-line message naming the failing command when the build fails", () => {
    const root = fakeRenderer();
    const { env } = fakeNpm(true);
    const r = run(root, ["x"], env);
    expect(r.status).toBe(4);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("npm run build");
  });
});
