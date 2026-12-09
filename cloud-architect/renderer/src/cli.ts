#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Command = {
  summary: string;
  run: (args: string[]) => Promise<number>;
};

const notImplemented = (name: string) => async (): Promise<number> => {
  console.error(`${name}: not implemented yet`);
  return 1;
};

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
    run: notImplemented("setup-icons"),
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
