/** Compares two diagram JSON values and returns one line per difference. Pure and deterministic. */

type Item = { id?: unknown } & Record<string, unknown>;

const KINDS = ["node", "group", "edge"] as const;
const KEYS: Record<(typeof KINDS)[number], string> = { node: "nodes", group: "groups", edge: "edges" };
const LISTS = ["requirements", "useCases", "assumptions", "risks", "openQuestions", "securityNotes", "costNotes"];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const clip = (s: string) => {
  const t = s.replace(/\s+/g, " ");
  return t.length > 100 ? `${t.slice(0, 97)}...` : t;
};
const items = (d: unknown, key: string): Item[] => {
  const v = (d as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? (v.filter((x) => x && typeof x === "object" && typeof (x as Item).id === "string") as Item[]) : [];
};
const strings = (d: unknown, key: string): string[] => {
  const v = (d as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? v.map(String) : [];
};

export function diffDiagrams(a: unknown, b: unknown): string[] {
  const out: string[] = [];
  for (const kind of KINDS) {
    const before = new Map(items(a, KEYS[kind]).map((x) => [x.id as string, x]));
    const after = new Map(items(b, KEYS[kind]).map((x) => [x.id as string, x]));
    for (const [id] of after) if (!before.has(id)) out.push(`+ ${kind} ${id}`);
    for (const [id] of before) if (!after.has(id)) out.push(`- ${kind} ${id}`);
    for (const [id, x] of before) {
      const y = after.get(id);
      if (!y) continue;
      const fields = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => k !== "id" && !same(x[k], y[k])).sort();
      if (fields.length) out.push(`~ ${kind} ${id} (${fields.join(", ")})`);
    }
  }
  for (const key of ["title", "summary"]) {
    const x = (a as Record<string, unknown> | null)?.[key];
    const y = (b as Record<string, unknown> | null)?.[key];
    if (!same(x, y)) out.push(`~ ${key}`);
  }
  for (const key of LISTS) {
    const x = strings(a, key);
    const y = strings(b, key);
    for (const t of y) if (!x.includes(t)) out.push(`+ ${key}: ${clip(t)}`);
    for (const t of x) if (!y.includes(t)) out.push(`- ${key}: ${clip(t)}`);
  }
  return out;
}
