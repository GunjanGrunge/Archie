#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCatalog, defaultAliasesPath } from "./icons/catalog.js";
import { defaultCacheDir, ensureIconPacks, IconSetupError, loadSources } from "./icons/fetch.js";

type Command = {
  summary: string;
  run: (args: string[]) => Promise<number>;
};

const notImplemented = (name: string) => async (): Promise<number> => {
  console.error(`${name}: not implemented yet`);
  return 1;
};

async function setupIcons(args: string[]): Promise<number> {
  let cacheDir = defaultCacheDir();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cache-dir" && args[i + 1] !== undefined) cacheDir = args[++i];
    else {
      console.error(`setup-icons: unexpected argument ${args[i]}\nUsage: setup-icons [--cache-dir <dir>]`);
      return 2;
    }
  }
  cacheDir = resolve(cacheDir);
  const sources = loadSources();
  console.log(`Installing official icon packs into ${cacheDir}`);
  try {
    await ensureIconPacks({ cacheDir, sources, onWarning: (message) => console.warn(message) });
  } catch (err) {
    if (err instanceof IconSetupError) {
      console.error(err.message);
      return 1;
    }
    throw err;
  }
  const catalog = buildCatalog(cacheDir, defaultAliasesPath());
  for (const provider of ["azure", "aws", "gcp"] as const) {
    console.log(`  ${provider}: ${catalog.list(provider).length} icons`);
  }
  console.log("Icons are used unmodified under each vendor's terms:");
  for (const url of [...new Set(sources.map((s) => s.licenceUrl))]) console.log(`  ${url}`);
  return 0;
}

const commands: Record<string, Command> = {
  render: {
    summary: "Render a diagram JSON file to png, jpeg, html or pptx",
    run: notImplemented("render"),
  },
  validate: {
    summary: "Validate a diagram JSON file against the schema",
    run: notImplemented("validate"),
  },
  "setup-icons": {
    summary: "Download and prepare cloud provider icon packs",
    run: setupIcons,
  },
};

function helpText(): string {
  const lines = ["Usage: cloud-architect <command> [options]", "", "Commands:"];
  for (const [name, c] of Object.entries(commands)) {
    lines.push(`  ${name.padEnd(12)}${c.summary}`);
  }
  lines.push("", "Options:", "  --help      Show this help");
  return lines.join("\n");
}

export async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === "--help" || name === "-h") {
    console.log(helpText());
    return 0;
  }
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) {
    console.error(`Unknown command: ${name}\n`);
    console.error(helpText());
    return 2;
  }
  return command.run(rest);
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
