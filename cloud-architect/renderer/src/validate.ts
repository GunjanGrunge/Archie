import { DiagramSchema, type Diagram } from "./schema.js";

export interface Issue {
  code: "dangling-edge" | "unknown-child" | "duplicate-id" | "cycle" | "unknown-icon" | "schema";
  message: string;
  ref?: string;
}

/** The hint added to an unknown icon whose provider has no installed icon pack. */
export const missingPackHint = (provider: string) => `${provider} icon pack is not installed: run setup-icons or see README (Icon packs)`;

export function validateDiagram(
  input: unknown,
  hasIcon: (id: string) => boolean,
  /** Optional: the exact catalog id an unknown icon text probably means (an alias or other spelling). */
  suggestIcon?: (text: string) => string | undefined,
  /** Optional: cloud providers whose icon pack is not installed (adds a hint to their unknown icons). */
  missingProviders?: ReadonlySet<string>,
): { ok: boolean; issues: Issue[]; diagram?: Diagram } {
  const parsed = DiagramSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({
        code: "schema" as const,
        message: `${i.path.join(".") || "(root)"}: ${i.message}`,
      })),
    };
  }
  const diagram = parsed.data;
  const issues: Issue[] = [];
  let fatal = false;
  const push = (issue: Issue, isFatal = true) => {
    issues.push(issue);
    if (isFatal) fatal = true;
  };

  // duplicate ids across nodes, groups and edges
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const id of [
    ...diagram.nodes.map((n) => n.id),
    ...diagram.groups.map((g) => g.id),
    ...diagram.edges.map((e) => e.id),
  ]) {
    if (seen.has(id) && !dupes.has(id)) {
      dupes.add(id);
      push({ code: "duplicate-id", message: `Duplicate id "${id}"`, ref: id });
    }
    seen.add(id);
  }

  const nodeIds = new Set(diagram.nodes.map((n) => n.id));
  const groupIds = new Set(diagram.groups.map((g) => g.id));

  for (const e of diagram.edges) {
    for (const end of [e.from, e.to]) {
      if (!nodeIds.has(end)) {
        push({
          code: "dangling-edge",
          message: `Edge "${e.id}" references missing node "${end}"`,
          ref: end,
        });
      }
    }
  }

  for (const g of diagram.groups) {
    for (const c of g.children) {
      if (!nodeIds.has(c) && !groupIds.has(c)) {
        push({
          code: "unknown-child",
          message: `Group "${g.id}" has undefined child "${c}"`,
          ref: c,
        });
      }
    }
  }

  // cycle detection: DFS over group children
  const childrenOf = new Map(diagram.groups.map((g) => [g.id, g.children]));
  const state = new Map<string, 1 | 2>(); // 1 = in progress, 2 = done
  const reported = new Set<string>();
  const visit = (id: string): void => {
    state.set(id, 1);
    for (const c of childrenOf.get(id) ?? []) {
      if (!childrenOf.has(c)) continue;
      const s = state.get(c);
      if (s === 1) {
        if (!reported.has(c)) {
          reported.add(c);
          push({ code: "cycle", message: `Group cycle involving "${c}"`, ref: c });
        }
      } else if (s === undefined) {
        visit(c);
      }
    }
    state.set(id, 2);
  };
  for (const id of childrenOf.keys()) {
    if (!state.has(id)) visit(id);
  }

  // warning-class: does not affect ok
  for (const n of diagram.nodes) {
    if (!hasIcon(n.icon)) {
      const hint = suggestIcon?.(n.icon);
      const provider = n.icon.split(".")[0];
      push(
        {
          code: "unknown-icon",
          message:
            `Unknown icon "${n.icon}" on node "${n.id}"` +
            (hint ? `: "${n.icon}" is not a catalog id; did you mean ${hint}?` : "") +
            (missingProviders?.has(provider) ? `: ${missingPackHint(provider)}` : ""),
          ref: n.id,
        },
        false,
      );
    }
  }

  return { ok: !fatal, issues, diagram };
}
