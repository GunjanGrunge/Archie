import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { clientAssumptions, clientNotes, stripNeeds } from "../src/export/client-text.js";
import { toHtml } from "../src/export/html.js";
import { toPptx } from "../src/export/pptx.js";
import type { Diagram } from "../src/schema.js";
import { readDeck } from "./helpers/deck.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = ["real-run-aws-retail.json", "real-run-azure-expenses.json"];
const FORBIDDEN = ["Needs network-topology", "Needs compute-data", "Needs identity-security", "Needs ops-cost-review", "Wiring:", "Omitted for budget", "Node budget exceeded"];

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" viewBox="0 0 100 50"><rect width="100" height="50" fill="#eee"/></svg>';
function png(w = 1600, h = 900): Buffer {
  const p = new PNG({ width: w, height: h });
  p.data.fill(255);
  return PNG.sync.write(p);
}
const load = (name: string): Diagram => JSON.parse(readFileSync(join(here, "fixtures", name), "utf8")) as Diagram;
const numbering = (d: Diagram): Record<string, number> => Object.fromEntries(d.nodes.map((n, i) => [n.id, i + 1]));
const htmlText = (html: string): string =>
  html
    .replace(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>|<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

describe("client-text", () => {
  it("removes a leading 'Needs <agent>:' and capitalises the rest", () => {
    expect(stripNeeds("Needs network-topology: the link relies on one line.")).toBe("The link relies on one line.");
    expect(stripNeeds("needs compute-data:   backups are missing")).toBe("Backups are missing");
    expect(stripNeeds("Needs composer: decide")).toBe("Decide");
    expect(stripNeeds("Needs some-new-agent: x")).toBe("X");
  });

  it("leaves ordinary text alone", () => {
    expect(stripNeeds("Needs more budget: maybe")).toBe("Needs more budget: maybe");
    expect(stripNeeds("The plan needs network-topology: no")).toBe("The plan needs network-topology: no");
    expect(stripNeeds("Needs compute-data:")).toBe("Needs compute-data:");
    expect(clientNotes(["Needs identity-security: a", "b"])).toEqual(["A", "b"]);
  });

  it("drops wiring and node-budget assumptions and rewrites omitted-for-budget ones", () => {
    expect(
      clientAssumptions([
        "Wiring: a -> b (why)",
        "  wiring :c -> d",
        "Node budget exceeded to cover: the log bucket (19 nodes in total)",
        "Omitted for budget: Macie, Inspector.",
        "no official icon: Entra ID tenant",
        "Keep this",
      ]),
    ).toEqual([
      "Not shown in this diagram, to keep it readable: Macie, Inspector.",
      "A neutral shape is used for Entra ID tenant because no official icon exists.",
      "Keep this",
    ]);
  });

  it("does not modify its input", () => {
    const input = ["Wiring: a -> b", "Needs compute-data: x"];
    const copy = [...input];
    clientAssumptions(input);
    clientNotes(input);
    expect(input).toEqual(copy);
  });
});

describe.each(FIXTURES)("client exports of %s", (name) => {
  const d = load(name);
  const before = JSON.stringify(d);

  it("the fixture really contains internal bookkeeping (the test would otherwise prove nothing)", () => {
    const all = [...d.assumptions, ...d.risks, ...d.openQuestions, ...d.costNotes, ...d.securityNotes].join("\n");
    expect(FORBIDDEN.some((f) => all.includes(f))).toBe(true);
  });

  it("the HTML page contains none of the internal markers", () => {
    const text = htmlText(toHtml(d, SVG, numbering(d)));
    for (const f of FORBIDDEN) expect(text, f).not.toContain(f);
  });

  it("the deck contains none of the internal markers, also not in the derived next steps", async () => {
    const deck = readDeck(await toPptx(d, png(), numbering(d)));
    for (const f of FORBIDDEN) expect(deck.text, f).not.toContain(f);
    expect(deck.text).not.toMatch(/(Resolve|Mitigate): Needs /);
  });

  it("exports do not modify the diagram", async () => {
    const file = join(here, "fixtures", name);
    const bytes = readFileSync(file);
    await toPptx(d, png(), numbering(d));
    toHtml(d, SVG, numbering(d));
    expect(JSON.stringify(d)).toBe(before);
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });
});

describe("client exports keep real content", () => {
  it("the AWS risks panel keeps the sentence after the prefix, capitalised", () => {
    const d = load("real-run-aws-retail.json");
    const html = htmlText(toHtml(d, SVG, numbering(d)));
    expect(html).toContain("Only the order services and the database exist in Frankfurt");
    expect(html).toContain("Not shown in this diagram, to keep it readable:");
  });
});
