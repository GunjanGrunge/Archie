import { describe, it, expect, vi, afterEach } from "vitest";
import { folderSlug } from "../src/slug.js";
import { main, slugify } from "../src/cli.js";

afterEach(() => vi.restoreAllMocks());

describe("folderSlug (ASCII folder name for diagrams/<slug>/)", () => {
  it.each([
    ["   ", "diagram"],
    ["", "diagram"],
    ["日本語", "diagram"],
    ["Überprüfung", "berpr-fung"],
    ["CON", "con-diagram"],
    ["com1", "com1-diagram"],
    ["LPT9", "lpt9-diagram"],
    ["../../etc", "etc"],
    ["C:\\x", "c-x"],
    ["a--b", "a-b"],
    ["2024 DR plan", "2024-dr-plan"],
    [".hidden.", "hidden"],
    ["Contoso Azure Landing Zone", "contoso-azure-landing-zone"],
  ])("%j -> %j", (title, slug) => expect(folderSlug(title)).toBe(slug));

  it("cuts to 60 characters without a trailing hyphen", () => {
    const s = folderSlug("a".repeat(59) + " bbbbbbbbbb");
    expect(s.length).toBeLessThanOrEqual(60);
    expect(s).toBe("a".repeat(59));
    expect(folderSlug("x".repeat(100))).toHaveLength(60);
  });

  it("a long title is cut at the last whole word, a single long word is hard-cut", () => {
    const s = folderSlug("Contoso retail bank customer onboarding and payments platform on AWS");
    expect(s.length).toBeLessThanOrEqual(60);
    expect(s).toBe("contoso-retail-bank-customer-onboarding-and-payments");
    expect(s).not.toMatch(/-$/);
    expect(folderSlug("x".repeat(100))).toBe("x".repeat(60));
    // the last hyphen would leave fewer than 20 characters: hard cut
    expect(folderSlug("abcdefghij " + "y".repeat(80))).toBe(("abcdefghij-" + "y".repeat(80)).slice(0, 60));
    // the first 60 characters already end on a whole word (a hyphen follows)
    expect(folderSlug("a".repeat(30) + " " + "b".repeat(29) + " cc")).toBe("a".repeat(30) + "-" + "b".repeat(29));
  });

  it("never contains path characters, dots or non-ASCII, and is idempotent", () => {
    for (const t of ["a/b\\c", "ñandú café", "x.y", "--x--"]) {
      const s = folderSlug(t);
      expect(s).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(folderSlug(s)).toBe(s === "con" ? "con-diagram" : s);
    }
  });

  it("the file-name slug of render keeps Unicode letters (a different, explicit rule)", () => {
    expect(slugify("日本語 Café")).toBe("日本語-café");
    expect(folderSlug("日本語 Café")).toBe("caf");
  });

  it("the slug command prints the folder slug", async () => {
    let out = "";
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void (out += a.join(" ")));
    expect(await main(["slug", "Contoso Landing Zone"])).toBe(0);
    expect(out).toBe("contoso-landing-zone");
  });

  it("the slug command wants exactly one argument and says to quote the title", async () => {
    let err = "";
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void (err += a.join(" ") + "\n"));
    expect(await main(["slug", "Contoso", "Landing"])).toBe(2);
    expect(err).toMatch(/quote the title/);
  });

  it("the slug command needs a title", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(["slug"])).toBe(2);
  });
});
