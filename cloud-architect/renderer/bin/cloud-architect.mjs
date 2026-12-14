#!/usr/bin/env node
// Launcher for the cloud-architect renderer: pure Node, no dependencies.
// On first run it installs the dependencies and builds the renderer, then forwards its arguments
// to the CLI (dist/cli.js). Exit codes are the CLI's, plus 4 when the first-run setup fails.
// The notice and npm's output go to stderr, so stdout carries only the command's own output.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXIT_SETUP = 4;
const LOCK_STALE_MS = 15 * 60 * 1000; // a lock older than this is abandoned
const LOCK_WAIT_MS = 10 * 60 * 1000; // how long to wait for another process that is setting up

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(root, "dist", "cli.js");
const srcPath = join(root, "src");
const modulesPath = join(root, "node_modules");
const okMarker = join(modulesPath, ".install-ok"); // written only after a successful install
const lockPath = join(root, ".first-run.lock");

/** Newest modification time of any file below `dir` (0 when there is none). */
function newestMtime(dir) {
  let newest = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    newest = Math.max(newest, e.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

function needsInstall() {
  return !existsSync(okMarker);
}

/** Dev checkouts (src/ present) must not serve a dist that is older than the sources. */
function needsBuild() {
  if (!existsSync(cliPath)) return true;
  if (!existsSync(srcPath)) return false;
  try {
    return newestMtime(srcPath) > statSync(cliPath).mtimeMs;
  } catch {
    return false;
  }
}

/** Runs `npm <args>` in the renderer folder; returns an error message, or undefined on success. */
function npm(args) {
  const shown = `npm ${args.join(" ")}`;
  // Windows needs a shell to start npm.cmd; the arguments are fixed words, so nothing is escaped.
  const r = spawnSync("npm", args, { cwd: root, stdio: ["ignore", 2, 2], shell: process.platform === "win32" });
  if (r.error) return `cloud-architect: cannot run \`${shown}\` in "${root}": ${r.error.message} (is Node.js with npm installed and on PATH?)`;
  if (r.status !== 0) return `cloud-architect: \`${shown}\` failed in "${root}" (exit code ${r.status ?? r.signal}); see the output above.`;
  return undefined;
}

/** A developer checkout (test tooling installed, or both src/ and tests/ next to the launcher): never stripped to production dependencies. */
function isDevCheckout() {
  return existsSync(join(modulesPath, "vitest")) || (existsSync(srcPath) && existsSync(join(root, "tests")));
}

function setup() {
  if (needsInstall()) {
    const dev = isDevCheckout();
    if (dev && existsSync(join(modulesPath, "typescript", "package.json"))) {
      // Complete enough to build: keep it exactly as it is (an `npm ci --omit=dev` would strip vitest and friends).
      writeFileSync(okMarker, new Date().toISOString());
    } else {
      // A node_modules without the marker may be a working install from before the marker existed, or the
      // leftover of an interrupted one: install over it, and remove it only if the install fails.
      // End users get the lightweight install; a dev checkout without node_modules gets the FULL one.
      const flags = [...(dev ? [] : ["--omit=dev"]), "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"];
      const failure = npm([existsSync(join(root, "package-lock.json")) ? "ci" : "install", ...flags]);
      if (failure) {
        rmSync(modulesPath, { recursive: true, force: true }); // so the next run installs again
        return failure;
      }
      mkdirSync(modulesPath, { recursive: true });
      writeFileSync(okMarker, new Date().toISOString());
    }
  }
  if (needsBuild()) return npm(["run", "build"]);
  return undefined;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function lockIsStale() {
  let age;
  try {
    age = Date.now() - statSync(lockPath).mtimeMs;
  } catch {
    return true; // vanished
  }
  if (age > LOCK_STALE_MS) return true;
  try {
    const { pid } = JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8"));
    return typeof pid === "number" && !processAlive(pid);
  } catch {
    return false; // owner file not written yet: the lock is brand new
  }
}

function lockOwnedByMe() {
  try {
    return JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")).pid === process.pid;
  } catch {
    return false;
  }
}

/** Takes the first-run lock; waits for another process that holds a fresh one. Returns false after the wait limit. */
async function acquireLock() {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lockPath);
      writeFileSync(join(lockPath, "owner.json"), JSON.stringify({ pid: process.pid, time: Date.now() }));
      return true;
    } catch (err) {
      if (err.code !== "EEXIST") return false; // cannot lock (read-only folder?): go on without
    }
    if (lockIsStale()) {
      // Never delete the live lock path itself: another waiter may have replaced the stale lock with its own
      // fresh one in the meantime. Rename the lock aside (atomic, only one waiter wins) and delete that.
      const aside = `${lockPath}.stale-${process.pid}-${Date.now()}`;
      try {
        renameSync(lockPath, aside);
        rmSync(aside, { recursive: true, force: true });
      } catch {
        // someone else got there first
      }
      continue;
    }
    if (Date.now() > deadline) return false;
    await sleep(500);
  }
}

if (needsInstall() || needsBuild()) {
  console.error("cloud-architect: first run setup (installing and building the renderer)...");
  const locked = await acquireLock();
  let failure;
  try {
    // Another process may have finished the setup while we waited.
    if (needsInstall() || needsBuild()) failure = setup();
  } finally {
    if (locked && lockOwnedByMe()) rmSync(lockPath, { recursive: true, force: true });
  }
  if (failure) {
    console.error(failure);
    process.exit(EXIT_SETUP);
  }
}

const cli = await import(pathToFileURL(cliPath).href);
process.exitCode = await cli.runCli(process.argv.slice(2));
