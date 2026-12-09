import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { validateDiagram } from "../src/validate.js";

const base = () =>
  JSON.parse(readFileSync(new URL("./fixtures/minimal.json", import.meta.url), "utf8"));
const yes = () => true;

describe("validateDiagram", () => {
  it("accepts the minimal fixture and defaults notes to []", () => {
    const r = validateDiagram(base(), yes);
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.diagram?.securityNotes).toEqual([]);
    expect(r.diagram?.costNotes).toEqual([]);
  });
  it("keeps securityNotes and costNotes when present", () => {
    const d = { ...base(), securityNotes: ["s"], costNotes: ["c"] };
    const r = validateDiagram(d, yes);
    expect(r.ok).toBe(true);
    expect(r.diagram?.securityNotes).toEqual(["s"]);
    expect(r.diagram?.costNotes).toEqual(["c"]);
  });
  it("flags dangling-edge", () => {
    const d = base();
    d.edges.push({ id: "e2", from: "fw", to: "missing" });
    const r = validateDiagram(d, yes);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "dangling-edge")).toBe(true);
  });
  it("flags unknown-child", () => {
    const d = base();
    d.groups[0].children.push("ghost");
    const r = validateDiagram(d, yes);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "unknown-child" && i.ref === "ghost")).toBe(true);
  });
  it("flags duplicate-id", () => {
    const d = base();
    d.nodes.push({ id: "fw", label: "Dup", icon: "azure.firewall" });
    const r = validateDiagram(d, yes);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "duplicate-id" && i.ref === "fw")).toBe(true);
  });
  it("flags cycle for a group containing itself", () => {
    const d = base();
    d.groups[0].children.push("vnet");
    const r = validateDiagram(d, yes);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === "cycle")).toBe(true);
  });
  it("flags cycle across two groups", () => {
    const d = base();
    d.groups = [
      { id: "a", label: "A", provider: "aws", kind: "vpc", children: ["b"] },
      { id: "b", label: "B", provider: "aws", kind: "subnet", children: ["a"] },
    ];
    const r = validateDiagram(d, yes);
    expect(r.issues.some((i) => i.code === "cycle")).toBe(true);
  });
  it("unknown-icon is a warning: ok stays true", () => {
    const r = validateDiagram(base(), (id) => id !== "azure.firewall");
    expect(r.ok).toBe(true);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ code: "unknown-icon", ref: "fw" });
    expect(r.diagram).toBeDefined();
  });
  it("non-object input gives schema", () => {
    for (const input of ["x", null, 42, []]) {
      const r = validateDiagram(input, yes);
      expect(r.ok).toBe(false);
      expect(r.issues[0].code).toBe("schema");
      expect(r.diagram).toBeUndefined();
    }
  });
});
