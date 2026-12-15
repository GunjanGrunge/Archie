// Text measurement shared by layout (group sizes) and SVG drawing (wrapping, label boxes).

/**
 * Advance widths per 1000 em of ASCII 32..126 in Noto Sans Regular and Bold, the fonts the rasteriser
 * embeds (read from the bundled TTF files' hmtx tables). Other fonts named in the SVG (Segoe UI, Helvetica,
 * Arial) are slightly narrower, so these widths are a safe upper estimate for them too.
 */
const REGULAR = [
  260, 269, 408, 646, 572, 831, 732, 225, 300, 300, 551, 572, 268, 322, 268, 372, 572, 572, 572, 572, 572, 572, 572, 572,
  572, 572, 268, 268, 572, 572, 572, 434, 899, 639, 650, 632, 730, 556, 519, 728, 741, 339, 273, 619, 524, 907, 760, 781,
  605, 781, 622, 549, 556, 731, 600, 930, 586, 566, 572, 329, 372, 329, 572, 444, 281, 561, 615, 480, 615, 564, 344, 615,
  618, 258, 258, 534, 258, 935, 618, 605, 615, 615, 413, 479, 361, 618, 508, 786, 529, 510, 470, 380, 551, 380, 572,
];
const BOLD = [
  260, 282, 479, 646, 572, 902, 750, 266, 339, 339, 542, 572, 285, 320, 281, 415, 572, 572, 572, 572, 572, 572, 572, 572,
  572, 572, 281, 285, 572, 572, 572, 477, 898, 692, 665, 642, 732, 560, 549, 724, 765, 389, 331, 664, 559, 943, 813, 791,
  621, 791, 656, 551, 577, 756, 650, 967, 670, 626, 579, 331, 415, 331, 572, 411, 365, 599, 632, 516, 632, 597, 387, 632,
  650, 299, 298, 620, 298, 975, 650, 625, 632, 632, 447, 502, 434, 650, 571, 856, 578, 571, 493, 394, 551, 394, 572,
];

const isWide = (cp: number) =>
  (cp >= 0x1100 && cp <= 0x115f) ||
  (cp >= 0x2e80 && cp <= 0xa4cf) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe30 && cp <= 0xfe6f) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x20000 && cp <= 0x3fffd);

export function charWidth(ch: string, size: number, bold = false): number {
  const cp = ch.codePointAt(0)!;
  if (cp >= 32 && cp <= 126) return (size * (bold ? BOLD : REGULAR)[cp - 32]) / 1000;
  if (isWide(cp)) return size;
  if (cp >= 0x300 && cp <= 0x36f) return 0; // combining marks
  return size * (bold ? 0.68 : 0.64); // accented Latin, Greek, Cyrillic: about an average capital
}

export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const ch of s) w += charWidth(ch, size, bold);
  return w;
}

export function ellipsize(s: string, size: number, maxW: number, bold = false): string {
  if (textWidth(s, size, bold) <= maxW) return s;
  const chars = [...s];
  while (chars.length > 0 && textWidth(chars.join("") + "…", size, bold) > maxW) chars.pop();
  return chars.join("").trimEnd() + "…";
}

/** Wraps by measured width; at most maxLines lines, the last one ellipsised when text is cut. */
export function wrapText(text: string, size: number, maxW: number, maxLines: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = cur ? cur + " " + word : word;
    if (textWidth(candidate, size) <= maxW) {
      cur = candidate;
      continue;
    }
    if (cur) lines.push(cur);
    // A word that is too long on its own is broken by character.
    let piece = "";
    for (const ch of word) {
      if (piece && textWidth(piece + ch, size) > maxW) {
        lines.push(piece);
        piece = "";
      }
      piece += ch;
    }
    cur = piece;
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = ellipsize(lines.slice(maxLines - 1).join(" "), size, maxLines === 0 ? 0 : maxW);
  return kept;
}
