import { describe, it, expect, vi, afterEach } from "vitest";
import { main } from "../src/cli.js";

afterEach(() => vi.restoreAllMocks());

describe("cli main", () => {
  it("prints help listing commands and returns 0", async () => {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((s?: unknown) => {
      out.push(String(s));
    });
    expect(await main(["--help"])).toBe(0);
    const text = out.join("\n");
    for (const c of ["render", "validate", "setup-icons"]) expect(text).toContain(c);
  });

  it("returns non-zero for an unknown command", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["bogus"])).not.toBe(0);
  });
});
