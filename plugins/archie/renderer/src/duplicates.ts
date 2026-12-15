/**
 * Detects one shared service drawn twice (for example AWS WAF once by the network specialist and once by the
 * security specialist). Conservative on purpose: a missed duplicate costs less than a false alarm.
 *
 * Two nodes are reported when they have the same icon and either
 *  - the same label after lower-casing and collapsing whitespace (a trailing parenthetical such as " (DR)"
 *    is part of the label, so "Database (DR)" and "Database" are different), or
 *  - one label is the other plus a duplicate marker: a trailing " 2", " second", " another" (optionally in
 *    parentheses) or a leading "second " / "another ". "Subnet 1" and "Subnet 2" are NOT duplicates.
 */

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

const TRAILING_MARKER = /^(.*\S)\s+(?:\(\s*(?:2|second|another)\s*\)|2|second|another)$/;
const LEADING_MARKER = /^(?:second|another)\s+(\S.*)$/;

/** The label without a duplicate marker, or undefined when it has none. */
function unmarked(label: string): string | undefined {
  const t = label.match(TRAILING_MARKER);
  if (t) return t[1];
  const l = label.match(LEADING_MARKER);
  return l ? l[1] : undefined;
}

export interface NodeLike {
  id: string;
  icon: string;
  label: string;
}

/** One `warning duplicate-node-icon-label ...` line per suspected duplicate pair. */
export function duplicateNodeIconLabels(nodes: readonly NodeLike[]): string[] {
  const out: string[] = [];
  const byIcon = new Map<string, NodeLike[]>();
  for (const n of nodes) byIcon.set(n.icon, [...(byIcon.get(n.icon) ?? []), n]);
  for (const [icon, group] of byIcon) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = norm(group[i].label);
        const b = norm(group[j].label);
        if (!a || !b) continue;
        const same = a === b || unmarked(a) === b || unmarked(b) === a;
        if (same) out.push(`warning duplicate-node-icon-label ${group[i].id}, ${group[j].id}: same icon "${icon}" and label "${group[i].label}"`);
      }
    }
  }
  return out;
}
