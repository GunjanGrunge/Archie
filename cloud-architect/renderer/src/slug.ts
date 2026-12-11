const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

/**
 * Folder name for `diagrams/<slug>/`: ASCII only (no transliteration: other letters count as separators),
 * lower case, runs of anything but a-z and 0-9 become one hyphen, no leading or trailing hyphen, at most
 * 60 characters. `diagram` when nothing is left; a Windows reserved name gets `-diagram` appended.
 * (The render command's file names use a different, Unicode-preserving rule: see `slugify` in cli.ts.)
 */
export function folderSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  if (!slug) return "diagram";
  return RESERVED.test(slug) ? `${slug}-diagram` : slug;
}
