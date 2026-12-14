import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import { PNG } from "pngjs";
import { displayAssumption, toHtml } from "../src/export/html.js";
import { toPptx } from "../src/export/pptx.js";
import type { Diagram } from "../src/schema.js";

function diagram(over: Partial<Diagram> = {}): Diagram {
  return {
    schemaVersion: 1,
    title: "T",
    summary: "S",
    requirements: [],
    useCases: [],
    nodes: [{ id: "a", label: "A", icon: "generic.server", note: "n" }],
    groups: [],
    edges: [],
    assumptions: ["No official icon: Entra ID tenant", "Keep this one", "no official icon:   ", "approximate icon: Managed HSM shown with Dedicated HSM"],
    risks: [],
    openQuestions: [],
    securityNotes: [],
    costNotes: [],
    ...over,
  };
}
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" viewBox="0 0 100 50"><rect width="100" height="50" fill="#eee"/></svg>';

describe("displayAssumption", () => {
  it("turns 'no official icon: X' into a plain sentence, case-insensitively, and leaves other text alone", () => {
    expect(displayAssumption("no official icon: Entra ID tenant")).toBe("A neutral shape is used for Entra ID tenant because no official icon exists.");
    expect(displayAssumption("NO OFFICIAL ICON: Azure Bastion.")).toBe("A neutral shape is used for Azure Bastion because no official icon exists.");
    expect(displayAssumption("Keep this one")).toBe("Keep this one");
    expect(displayAssumption("approximate icon: Managed HSM shown with Dedicated HSM")).toBe(
      "Managed HSM is shown with a similar icon (Dedicated HSM) because no exact official icon exists.",
    );
    expect(displayAssumption("Approximate Icon: Entra External ID shown with External Identities.")).toBe(
      "Entra External ID is shown with a similar icon (External Identities) because no exact official icon exists.",
    );
    expect(displayAssumption("approximate icon: nothing here")).toBe("approximate icon: nothing here");
    expect(displayAssumption("no official icon:")).toBe("no official icon:");
    expect(displayAssumption("We assume no official icon: here")).toBe("We assume no official icon: here");
  });
});

describe("bookkeeping text on the client pages", () => {
  it("HTML shows the sentence; the diagram data keeps the original", () => {
    const d = diagram();
    const html = toHtml(d, SVG, { a: 1 });
    expect(html).toContain("<li>A neutral shape is used for Entra ID tenant because no official icon exists.</li>");
    expect(html).not.toContain("No official icon: Entra");
    expect(html).toContain("<li>Managed HSM is shown with a similar icon (Dedicated HSM) because no exact official icon exists.</li>");
    expect(html).not.toContain("approximate icon:");
    expect(d.assumptions[3]).toBe("approximate icon: Managed HSM shown with Dedicated HSM");
    expect(d.assumptions[0]).toBe("No official icon: Entra ID tenant");
  });

  it("PPTX assumptions slide shows the sentence", async () => {
    const png = PNG.sync.write(new PNG({ width: 40, height: 20 }));
    const buf = await toPptx(diagram(), png, { a: 1 });
    const zip = unzipSync(new Uint8Array(buf));
    const xml = Object.entries(zip)
      .filter(([n]) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .map(([, b]) => strFromU8(b))
      .join("\n");
    expect(xml).toContain("A neutral shape is used for Entra ID tenant because no official icon exists.");
    expect(xml).not.toContain("No official icon: Entra");
    expect(xml).toContain("Managed HSM is shown with a similar icon (Dedicated HSM) because no exact official icon exists.");
    expect(xml).not.toContain("approximate icon:");
  });
});

describe("HTML content security policy", () => {
  const html = toHtml(diagram(), SVG, { a: 1 });
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];

  it("has a CSP meta tag whose script hash matches the one inline script", () => {
    const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)![1];
    const hash = createHash("sha256").update(script, "utf8").digest("base64");
    expect(csp).toBe(`default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${hash}'`);
    expect(html.match(/<script\b/g)).toHaveLength(1);
  });

  it("has no inline event handlers, no external references and no script outside the hashed one", () => {
    const withoutScript = html.replace(/<script>[\s\S]*?<\/script>/, "");
    expect(withoutScript).not.toMatch(/\son[a-z]+\s*=/i);
    expect(withoutScript).not.toMatch(/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i);
    expect(withoutScript).not.toMatch(/javascript:/i);
  });
});
