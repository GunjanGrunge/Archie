const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

/**
 * More than 60 characters: cut at the last hyphen at or before character 60 when that keeps at least
 * 20 characters (a whole word), otherwise hard cut at 60. Never a trailing hyphen.
 */
function cutAtWord(slug: string): string {
  if (slug.length <= 60) return slug;
  const cut = slug[60] === "-" ? 60 : slug.lastIndexOf("-", 59);
  return (cut >= 20 ? slug.slice(0, cut) : slug.slice(0, 60)).replace(/-+$/, "");
}

/**
 * Folder name for `diagrams/<slug>/`: ASCII only (no transliteration: other letters count as separators),
 * lower case, runs of anything but a-z and 0-9 become one hyphen, no leading or trailing hyphen, at most
 * 60 characters (a longer slug is cut at the last whole word when that keeps 20 or more characters).
 * `diagram` when nothing is left; a Windows reserved name gets `-diagram` appended.
 * (The render command's file names use a different, Unicode-preserving rule: see `slugify` in cli.ts.)
 */
export function folderSlug(title: string): string {
  const slug = cutAtWord(
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, ""),
  );
  if (!slug) return "diagram";
  return RESERVED.test(slug) ? `${slug}-diagram` : slug;
}
