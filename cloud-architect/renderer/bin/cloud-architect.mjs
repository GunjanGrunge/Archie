#!/usr/bin/env node
// Launcher for the cloud-architect renderer: pure Node, no dependencies.
// On first run it installs the dependencies and builds the renderer, then forwards its arguments
// to the CLI (dist/cli.js). Exit codes are the CLI's, plus 4 when the first-run setup fails.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXIT_SETUP = 4;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(root, "dist", "cli.js");
const modulesPath = join(root, "node_modules");

/** Runs `npm <args>` in the renderer folder; returns an error message, or undefined on success. */
function npm(args) {
  const shown = `npm ${args.join(" ")}`;
  // Windows needs a shell to start npm.cmd; the arguments are fixed words, so nothing is escaped.
  const r = spawnSync("npm", args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (r.error) return `cloud-architect: cannot run \`${shown}\` in "${root}": ${r.error.message} (is Node.js with npm installed and on PATH?)`;
  if (r.status !== 0) return `cloud-architect: \`${shown}\` failed in "${root}" (exit code ${r.status ?? r.signal}); see the output above.`;
  return undefined;
}

function setup() {
  console.log("cloud-architect: first run setup (installing and building the renderer)...");
  if (!existsSync(modulesPath)) {
    const install = existsSync(join(root, "package-lock.json")) ? ["ci"] : ["install"];
    const failure = npm(install);
    if (failure) return failure;
  }
  return npm(["run", "build"]);
}

if (!existsSync(cliPath) || !existsSync(modulesPath)) {
  const failure = setup();
  if (failure) {
    console.error(failure);
    process.exit(EXIT_SETUP);
  }
}

const cli = await import(pathToFileURL(cliPath).href);
process.exitCode = await cli.runCli(process.argv.slice(2));
