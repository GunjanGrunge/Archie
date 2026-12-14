import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chmodSync, copyFileSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The flags of the first-run install: production dependencies only, no lifecycle scripts, quiet. */
const FLAGS = "--omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error";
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
function installOk(root: string): void {
  mkdirSync(join(root, "node_modules"), { recursive: true });
  writeFileSync(join(root, "node_modules", ".install-ok"), "ok");
}
function stubDist(root: string): void {
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist", "cli.js"), STUB_CLI);
  installOk(root);
}
const spawnArgs = (root: string, args: string[], env: Record<string, string>) =>
  [process.execPath, [join(root, "bin", "cloud-architect.mjs"), ...args], { encoding: "utf8" as const, env: { ...env, HOME: base, USERPROFILE: base } }] as const;
function run(root: string, args: string[], env: Record<string, string>): SpawnSyncReturns<string> {
  const [cmd, a, o] = spawnArgs(root, args, env);
  return spawnSync(cmd, a, o);
}
function runAsync(root: string, args: string[], env: Record<string, string>): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const [cmd, a, o] = spawnArgs(root, args, env);
  return new Promise((res) => {
    const child = spawn(cmd, a, { env: o.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => res({ status, stdout, stderr }));
  });
}

describe("launcher with the real build", () => {
  beforeAll(() => {
    // Always rebuild so dist matches the sources (offline: only tsc and a file copy), and mark the
    // existing dependencies as installed so the launcher does not try to reinstall them.
    const r = spawnSync("npm", ["run", "build"], { cwd: rendererRoot, encoding: "utf8", shell: !posix });
    if (r.status !== 0) throw new Error(`npm run build failed:\n${r.stdout}\n${r.stderr}`);
    writeFileSync(join(rendererRoot, "node_modules", ".install-ok"), "ok");
  }, 180_000);

  it("--help prints the command list on stdout, including list-icons, merge and check-fragment, and exits 0", () => {
    const r = spawnSync(process.execPath, [LAUNCHER, "--help"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    for (const c of ["render", "validate", "setup-icons", "list-icons", "merge", "check-fragment"]) expect(r.stdout).toContain(c);
  });

  it("forwards the exit code of the CLI (unknown command is 2)", () => {
    const r = spawnSync(process.execPath, [LAUNCHER, "no-such-command"], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Unknown command");
  });
});

describe("launcher in an installed renderer folder with spaces", () => {
  it("forwards arguments and the exit code without running npm, with a clean stderr", () => {
    const root = fakeRenderer();
    stubDist(root);
    const r = run(root, ["validate", "my file.json", "--x=ü"], { PATH: "" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(7);
    expect(JSON.parse(r.stdout)).toEqual(["validate", "my file.json", "--x=ü"]);
  });

  it("does not rebuild a dist that is newer than src/, and no src/ at all is fine", () => {
    const root = fakeRenderer();
    stubDist(root);
    mkdirSync(join(root, "src", "icons"), { recursive: true });
    const src = join(root, "src", "icons", "a.ts");
    writeFileSync(src, "x");
    const past = new Date(Date.now() - 60_000);
    utimesSync(src, past, past);
    const r = run(root, ["x"], { PATH: "" });
    expect(r.status).toBe(7);
    expect(r.stderr).toBe("");
  });
});

describe("launcher first-run setup", () => {
  it("fails with exit 4 and a message naming npm when npm cannot be run; the notice goes to stderr", () => {
    const root = fakeRenderer();
    const emptyBin = join(base, `${n++} empty bin`);
    mkdirSync(emptyBin);
    const r = run(root, ["--help"], { PATH: emptyBin });
    expect(r.status).toBe(4);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("first run setup");
    expect(r.stderr).toMatch(/cannot run `npm (ci|install) --omit=dev/);
    expect(existsSync(join(root, "dist"))).toBe(false);
    expect(existsSync(join(root, ".first-run.lock"))).toBe(false);
  });

  interface FakeOpts {
    failInstall?: boolean;
    failBuild?: boolean;
    slow?: boolean;
  }
  /** A fake `npm` on PATH that logs its arguments and creates node_modules / dist/cli.js like the real one would. */
  function fakeNpm(opts: FakeOpts = {}): { env: Record<string, string>; log: string } {
    const bin = join(base, `${n++} fake bin`);
    mkdirSync(bin);
    const log = join(bin, "calls.log");
    const pause = opts.slow ? "sleep 1; " : "";
    const script = [
      "#!/bin/sh",
      `echo "$*" >> "${log}"`,
      'case "$1" in',
      opts.failInstall
        ? "  ci|install) mkdir -p node_modules && echo partial > node_modules/partial.txt; exit 1 ;;"
        : `  ci|install) ${pause}mkdir -p node_modules ;;`,
      opts.failBuild
        ? "  run) exit 1 ;;"
        : `  run) ${pause}mkdir -p dist && printf '%s\\n' 'export async function runCli(argv) { console.log("built " + argv.join(",")); return 0; }' > dist/cli.js ;;`,
      "esac",
      "",
    ].join("\n");
    writeFileSync(join(bin, "npm"), script);
    chmodSync(join(bin, "npm"), 0o755);
    return { env: { PATH: `${bin}:/usr/bin:/bin` }, log };
  }
  const calls = (log: string) => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

  it.runIf(posix)("runs npm install (no lockfile) then npm run build, announces on stderr, writes the install marker, forwards the arguments", () => {
    const root = fakeRenderer();
    const { env, log } = fakeNpm();
    const r = run(root, ["list-icons", "--provider", "azure"], env);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("cloud-architect: first run setup (installing and building the renderer)...\n");
    expect(r.stdout).toBe("built list-icons,--provider,azure\n");
    expect(calls(log)).toEqual([`install ${FLAGS}`, "run build"]);
    expect(existsSync(join(root, "node_modules", ".install-ok"))).toBe(true);
    expect(existsSync(join(root, ".first-run.lock"))).toBe(false);
  });

  it.runIf(posix)("prefers npm ci when a lockfile exists", () => {
    const root = fakeRenderer();
    writeFileSync(join(root, "package-lock.json"), "{}");
    const { env, log } = fakeNpm();
    expect(run(root, ["x"], env).status).toBe(0);
    expect(calls(log)).toEqual([`ci ${FLAGS}`, "run build"]);
  });

  it.runIf(posix)("builds only when the install is marked complete but dist is missing", () => {
    const root = fakeRenderer();
    installOk(root);
    const { env, log } = fakeNpm();
    expect(run(root, ["x"], env).status).toBe(0);
    expect(calls(log)).toEqual(["run build"]);
  });

  it.runIf(posix)("installs over a node_modules without the marker (does not delete it first) and writes the marker", () => {
    const root = fakeRenderer();
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", "working-dep.txt"), "x");
    const { env, log } = fakeNpm();
    expect(run(root, ["x"], env).status).toBe(0);
    expect(calls(log)).toEqual([`install ${FLAGS}`, "run build"]);
    expect(existsSync(join(root, "node_modules", "working-dep.txt"))).toBe(true); // the fake npm does not wipe; the launcher did not either
    expect(existsSync(join(root, "node_modules", ".install-ok"))).toBe(true);
  });

  it.runIf(posix)("removes a markerless node_modules only when the install fails, so the next run installs again, exit 4", () => {
    const root = fakeRenderer();
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", "old.txt"), "x");
    const failing = fakeNpm({ failInstall: true });
    const r = run(root, ["x"], failing.env);
    expect(r.status).toBe(4);
    expect(r.stderr).toContain("npm install");
    expect(existsSync(join(root, "node_modules"))).toBe(false);
    const ok = fakeNpm();
    expect(run(root, ["x"], ok.env).status).toBe(0);
    expect(calls(ok.log)).toEqual([`install ${FLAGS}`, "run build"]);
  });

  it.runIf(posix)("exits 4 with one failure line naming the command when the build fails, keeping the install", () => {
    const root = fakeRenderer();
    const { env } = fakeNpm({ failBuild: true });
    const r = run(root, ["x"], env);
    expect(r.status).toBe(4);
    const lines = r.stderr.trim().split("\n");
    expect(lines).toHaveLength(2); // the notice, then the failure
    expect(lines[1]).toContain("npm run build");
    expect(existsSync(join(root, "node_modules", ".install-ok"))).toBe(true);
  });

  it.runIf(posix)("rebuilds when dist/cli.js is older than a file under src/", () => {
    const root = fakeRenderer();
    stubDist(root);
    mkdirSync(join(root, "src", "deeper"), { recursive: true });
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(root, "dist", "cli.js"), old, old);
    writeFileSync(join(root, "src", "deeper", "new.ts"), "x");
    const { env, log } = fakeNpm();
    const r = run(root, ["x"], env);
    expect(r.status).toBe(0);
    expect(calls(log)).toEqual(["run build"]);
    expect(r.stdout).toContain("built x");
  });

  describe("development checkout safeguard", () => {
    const FLAGS_DEV = "--ignore-scripts --no-audit --no-fund --loglevel=error";
    const pkg = (root: string, name: string) => {
      mkdirSync(join(root, "node_modules", name), { recursive: true });
      writeFileSync(join(root, "node_modules", name, "package.json"), "{}");
    };

    it.runIf(posix)("a checkout with vitest installed is never reinstalled or stripped: marker written, only the build runs", () => {
      const root = fakeRenderer();
      pkg(root, "vitest");
      pkg(root, "typescript");
      const { env, log } = fakeNpm();
      expect(run(root, ["x"], env).status).toBe(0);
      expect(calls(log)).toEqual(["run build"]);
      expect(existsSync(join(root, "node_modules", "vitest", "package.json"))).toBe(true);
      expect(existsSync(join(root, "node_modules", ".install-ok"))).toBe(true);
    });

    it.runIf(posix)("a complete dev install with a current dist runs no npm at all", () => {
      const root = fakeRenderer();
      pkg(root, "vitest");
      pkg(root, "typescript");
      mkdirSync(join(root, "dist"));
      writeFileSync(join(root, "dist", "cli.js"), STUB_CLI);
      const { env, log } = fakeNpm();
      expect(run(root, ["x"], env).status).toBe(7);
      expect(calls(log)).toEqual([]);
      expect(existsSync(join(root, "node_modules", ".install-ok"))).toBe(true);
    });

    it.runIf(posix)("src/ and tests/ without node_modules is a dev checkout: a FULL npm ci, never --omit=dev", () => {
      const root = fakeRenderer();
      mkdirSync(join(root, "src"));
      mkdirSync(join(root, "tests"));
      writeFileSync(join(root, "package-lock.json"), "{}");
      const { env, log } = fakeNpm();
      expect(run(root, ["x"], env).status).toBe(0);
      expect(calls(log)).toEqual([`ci ${FLAGS_DEV}`, "run build"]);
      expect(calls(log).join("\n")).not.toContain("--omit=dev");
    });

    it.runIf(posix)("a dev checkout whose node_modules lacks typescript is installed in full, not omitted", () => {
      const root = fakeRenderer();
      pkg(root, "vitest");
      const { env, log } = fakeNpm();
      expect(run(root, ["x"], env).status).toBe(0);
      expect(calls(log)).toEqual([`install ${FLAGS_DEV}`, "run build"]);
    });

    it.runIf(posix)("an end-user layout (src/ but no tests/, no vitest) keeps the lightweight --omit=dev install", () => {
      const root = fakeRenderer();
      mkdirSync(join(root, "src"));
      const { env, log } = fakeNpm();
      expect(run(root, ["x"], env).status).toBe(0);
      expect(calls(log)).toEqual([`install ${FLAGS}`, "run build"]);
    });
  });

  it.runIf(posix)("takes over a stale lock left by a dead process", () => {
    const root = fakeRenderer();
    mkdirSync(join(root, ".first-run.lock"));
    writeFileSync(join(root, ".first-run.lock", "owner.json"), JSON.stringify({ pid: 2 ** 22 - 3, time: Date.now() }));
    const { env, log } = fakeNpm();
    expect(run(root, ["x"], env).status).toBe(0);
    expect(calls(log)).toEqual([`install ${FLAGS}`, "run build"]);
  });

  it.runIf(posix)("two waiters finding the same stale lock take over safely and npm still runs once", async () => {
    const root = fakeRenderer();
    mkdirSync(join(root, ".first-run.lock"));
    writeFileSync(join(root, ".first-run.lock", "owner.json"), JSON.stringify({ pid: 2 ** 22 - 3, time: Date.now() }));
    const { env, log } = fakeNpm({ slow: true });
    const [a, b] = await Promise.all([runAsync(root, ["one"], env), runAsync(root, ["two"], env)]);
    expect([a.status, b.status]).toEqual([0, 0]);
    expect(calls(log)).toEqual([`install ${FLAGS}`, "run build"]);
    expect(readdirSync(root).filter((f) => f.startsWith(".first-run.lock"))).toEqual([]);
  }, 30_000);

  it.runIf(posix)("two concurrent first runs set up once: the second waits and then uses the result", async () => {
    const root = fakeRenderer();
    const { env, log } = fakeNpm({ slow: true });
    const [a, b] = await Promise.all([runAsync(root, ["one"], env), runAsync(root, ["two"], env)]);
    expect([a.status, b.status]).toEqual([0, 0]);
    expect(calls(log)).toEqual([`install ${FLAGS}`, "run build"]); // npm ran once, not twice
    expect(a.stdout + b.stdout).toContain("built one");
    expect(a.stdout + b.stdout).toContain("built two");
    expect(existsSync(join(root, ".first-run.lock"))).toBe(false);
  }, 30_000);
});
