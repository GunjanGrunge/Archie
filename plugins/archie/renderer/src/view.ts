import type { Diagram } from "./schema.js";

/** The views the specialists' id prefixes make possible: `net-` network, `sec-` security, `app-` application. */
export const VIEWS = {
  net: { prefix: "net-", title: "Network" },
  sec: { prefix: "sec-", title: "Security" },
  app: { prefix: "app-", title: "Application" },
} as const;
export type ViewName = keyof typeof VIEWS;

export function isViewName(v: string): v is ViewName {
  return Object.hasOwn(VIEWS, v);
}

/**
 * The part of a diagram a view shows: the nodes whose id starts with one of the views' prefixes, every
 * group that (directly or through other groups) contains such a node, and the edges whose BOTH ends are
 * kept nodes. Groups left with no kept descendant are dropped, and the `children` of the kept groups list
 * only kept ids. Ids are untouched; the input is not modified. The title gets a suffix such as
 * " (Network view)"; every other field is copied as it is.
 */
export function filterDiagramByView(d: Diagram, views: readonly ViewName[]): Diagram {
  const prefixes = views.map((v) => VIEWS[v].prefix);
  const keptNodes = new Set(d.nodes.filter((n) => prefixes.some((p) => n.id.startsWith(p))).map((n) => n.id));

  const groupsById = new Map(d.groups.map((g) => [g.id, g]));
  const keptGroups = new Set<string>();
  const state = new Map<string, boolean>(); // memo; a cycle (not valid anyway) counts as "nothing kept below"
  const hasKept = (id: string): boolean => {
    const memo = state.get(id);
    if (memo !== undefined) return memo;
    state.set(id, false);
    const g = groupsById.get(id);
    const result = g !== undefined && g.children.some((c) => keptNodes.has(c) || (groupsById.has(c) && hasKept(c)));
    state.set(id, result);
    if (result) keptGroups.add(id);
    return result;
  };
  for (const g of d.groups) hasKept(g.id);

  const names = views.map((v) => VIEWS[v].title);
  const suffix = names.length === 1 ? `${names[0]} view` : `${names.join(" + ")} views`;
  return {
    ...d,
    title: `${d.title} (${suffix})`,
    nodes: d.nodes.filter((n) => keptNodes.has(n.id)).map((n) => ({ ...n })),
    groups: d.groups
      .filter((g) => keptGroups.has(g.id))
      .map((g) => ({ ...g, children: g.children.filter((c) => keptNodes.has(c) || keptGroups.has(c)) })),
    edges: d.edges.filter((e) => keptNodes.has(e.from) && keptNodes.has(e.to)).map((e) => ({ ...e })),
  };
}
