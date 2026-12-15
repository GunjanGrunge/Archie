/**
 * Text shown to clients. The specialist agents leave bookkeeping in the diagram's text fields
 * ("Needs network-topology: ...", "Wiring: a -> b (...)", "Omitted for budget: ..."). That is useful in
 * diagram.json but must never reach the HTML page or the deck. These functions are pure: they return new
 * strings and never touch their input, so exports cannot change diagram.json.
 */

const KNOWN_AGENTS = ["network-topology", "identity-security", "compute-data", "ops-cost-review", "composer"];

/** `Needs <agent>:` where agent is a known specialist or any hyphenated kebab-case word. */
const NEEDS_PREFIX = new RegExp(`^\\s*needs\\s+(?:${KNOWN_AGENTS.join("|")}|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)\\s*:\\s*`, "i");

const upperFirst = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** Removes a leading "Needs <agent>:" and capitalises what is left; other text is returned unchanged. */
export function stripNeeds(text: string): string {
  const m = text.match(NEEDS_PREFIX);
  if (!m) return text;
  const rest = text.slice(m[0].length).trim();
  return rest ? upperFirst(rest) : text;
}

/** Risks, open questions, cost notes and security notes as a client reads them. */
export function clientNotes(items: readonly string[]): string[] {
  return items.map(stripNeeds);
}

/**
 * Assumptions that only record a missing vendor icon (`no official icon: <name>`, `approximate icon: <service> shown with <icon label>`) read as plain English on
 * the client-facing pages. diagram.json keeps the original text.
 */
export function displayAssumption(text: string): string {
  const a = text.match(/^\s*approximate icon\s*:\s*([\s\S]+?)\s+shown with\s+([\s\S]*?)\s*$/i);
  if (a) {
    const service = a[1].trim();
    const icon = a[2].replace(/[.;]+$/, "").trim();
    if (service && icon) return `${service} is shown with a similar icon (${icon}) because no exact official icon exists.`;
  }
  const m = text.match(/^\s*no official icon\s*:\s*([\s\S]*?)\s*$/i);
  if (!m || !m[1]) return text;
  const name = m[1].replace(/[.;]+$/, "").trim();
  return name ? `A neutral shape is used for ${name} because no official icon exists.` : text;
}

/**
 * Assumptions for clients: wiring notes and node-budget notes are dropped, "Omitted for budget: x" becomes a
 * plain sentence, icon notes are rewritten, "Needs <agent>:" prefixes are removed.
 */
export function clientAssumptions(items: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of items) {
    if (/^\s*wiring\s*:/i.test(raw)) continue;
    if (/^\s*node budget exceeded to cover\s*:/i.test(raw)) continue;
    const omitted = raw.match(/^\s*omitted for budget\s*:\s*([\s\S]*?)\s*$/i);
    if (omitted && omitted[1]) {
      out.push(`Not shown in this diagram, to keep it readable: ${omitted[1].replace(/[.;\s]+$/, "")}.`);
      continue;
    }
    out.push(displayAssumption(stripNeeds(raw)));
  }
  return out;
}
