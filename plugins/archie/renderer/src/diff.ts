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
const q = (id: string) => (/\s/.test(id) ? JSON.stringify(id) : id);
const val = (v: unknown) => {
  const t = JSON.stringify(v) ?? "undefined";
  return t.length > 80 ? `${t.slice(0, 77)}...` : t;
};
/** Old and new value of one changed field: scalars in full, arrays as counts plus the first difference. */
function change(x: unknown, y: unknown): string {
  if (Array.isArray(x) && Array.isArray(y)) {
    const i = [...Array(Math.max(x.length, y.length)).keys()].find((k) => !same(x[k], y[k])) ?? 0;
    return `${x.length} -> ${y.length} items, first difference at [${i}]: ${val(x[i])} -> ${val(y[i])}`;
  }
  return `${val(x)} -> ${val(y)}`;
}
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
    for (const [id] of after) if (!before.has(id)) out.push(`+ ${kind} ${q(id)}`);
    for (const [id] of before) if (!after.has(id)) out.push(`- ${kind} ${q(id)}`);
    for (const [id, x] of before) {
      const y = after.get(id);
      if (!y) continue;
      const fields = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => k !== "id" && !same(x[k], y[k])).sort();
      for (const f of fields) out.push(`~ ${kind} ${q(id)} ${f}: ${change(x[f], y[f])}`);
    }
  }
  for (const key of ["title", "summary"]) {
    const x = (a as Record<string, unknown> | null)?.[key];
    const y = (b as Record<string, unknown> | null)?.[key];
    if (!same(x, y)) out.push(`~ ${key}: ${change(x, y)}`);
  }
  for (const key of LISTS) {
    const x = strings(a, key);
    const y = strings(b, key);
    for (const t of y) if (!x.includes(t)) out.push(`+ ${key}: ${clip(t)}`);
    for (const t of x) if (!y.includes(t)) out.push(`- ${key}: ${clip(t)}`);
    if (x.length === y.length && !same(x, y) && x.every((t) => y.includes(t))) out.push(`~ ${key}: order changed`);
  }
  return out;
}
