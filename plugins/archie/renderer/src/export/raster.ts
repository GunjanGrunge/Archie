import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Resvg, initWasm } from "@resvg/resvg-wasm";

const require = createRequire(import.meta.url);

const FONT_FAMILY = "Noto Sans";

/**
 * Optional system fonts that add CJK glyph coverage. Best effort: the first one that exists is
 * loaded; if none exists (or reading fails) CJK characters are NOT drawn by resvg and show as
 * blank/notdef boxes, because resvg-wasm cannot see system fonts and the bundled Noto Sans is
 * Latin/Greek/Cyrillic only. Nothing else depends on these files.
 */
const CJK_FONT_CANDIDATES = [
  ...(process.platform === "win32"
    ? ["C:\\Windows\\Fonts\\msyh.ttc", "C:\\Windows\\Fonts\\YuGothR.ttc", "C:\\Windows\\Fonts\\malgun.ttf"]
    : []),
  // WSL: the Windows fonts are reachable through the mounted drive (listed only on Linux, and only used when the file exists)
  ...(process.platform === "linux" ? ["/mnt/c/Windows/Fonts/msyh.ttc"] : []),
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
  "/System/Library/Fonts/PingFang.ttc",
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
];

let wasmReady: Promise<void> | undefined;
let fontsReady: Promise<Uint8Array[]> | undefined;

function loadFonts(): Uint8Array[] {
  const dir = dirname(require.resolve("@expo-google-fonts/noto-sans"));
  const fonts: Uint8Array[] = [
    readFileSync(join(dir, "400Regular", "NotoSans_400Regular.ttf")),
    readFileSync(join(dir, "700Bold", "NotoSans_700Bold.ttf")),
  ];
  for (const f of CJK_FONT_CANDIDATES) {
    try {
      if (existsSync(f)) {
        fonts.push(readFileSync(f));
        break;
      }
    } catch {
      /* ignore unreadable system font */
    }
  }
  return fonts;
}

/** Memoised separately so a retry only repeats the part that failed. */
async function init(): Promise<Uint8Array[]> {
  if (!wasmReady) {
    const p = (async () => {
      try {
        await initWasm(readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
      } catch (e) {
        // The wasm module is process-global; another copy of this module may have initialised it.
        if (!(e instanceof Error && /already initialized/i.test(e.message))) throw e;
      }
    })();
    wasmReady = p;
    p.catch(() => {
      if (wasmReady === p) wasmReady = undefined;
    });
  }
  await wasmReady;
  if (!fontsReady) {
    const p = Promise.resolve().then(loadFonts);
    fontsReady = p;
    p.catch(() => {
      if (fontsReady === p) fontsReady = undefined;
    });
  }
  return fontsReady;
}

export const MAX_WIDTH = 16384;
/** Total pixel cap (100 megapixels), checked from the SVG aspect ratio before rendering. */
export const MAX_PIXELS = 100_000_000;

export function checkWidth(width: number): void {
  if (!Number.isInteger(width) || width <= 0) {
    throw new RangeError(`width must be a positive integer, got ${width}`);
  }
  if (width > MAX_WIDTH) {
    throw new RangeError(`width must be at most ${MAX_WIDTH}, got ${width}`);
  }
}

/** Narrowest default raster width (px). */
export const MIN_DEFAULT_WIDTH = 2400;

/** Native size of an SVG from its root element (`width`/`height`, else `viewBox`), or undefined when unknown. */
export function nativeSvgSize(svg: string): { width: number; height: number } | undefined {
  const root = svg.match(/<svg\b[^>]*>/i)?.[0];
  if (!root) return undefined;
  const num = (name: string) => {
    const m = root.match(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9.]+)\\s*(?:px)?\\s*["']`, "i"));
    return m ? Number(m[1]) : undefined;
  };
  let width = num("width");
  let height = num("height");
  if (!width || !height) {
    const vb = root.match(/\sviewBox\s*=\s*["']\s*[-0-9.e]+[\s,]+[-0-9.e]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i);
    if (vb) {
      width = Number(vb[1]);
      height = Number(vb[2]);
    }
  }
  return width && height && Number.isFinite(width) && Number.isFinite(height) ? { width, height } : undefined;
}

/**
 * Default raster width: twice the native width of the SVG (so small labels stay legible when a wide
 * diagram is shown at slide size), at least 2400 px, at most MAX_WIDTH, and reduced (never below 2400)
 * so that the picture stays within the megapixel cap.
 */
export function defaultWidth(svg: string): number {
  const size = nativeSvgSize(svg);
  if (!size) return MIN_DEFAULT_WIDTH;
  let width = Math.max(MIN_DEFAULT_WIDTH, Math.round(2 * size.width));
  width = Math.min(width, MAX_WIDTH);
  const byPixels = Math.floor(Math.sqrt((MAX_PIXELS * size.width) / size.height));
  return Math.max(MIN_DEFAULT_WIDTH, Math.min(width, byPixels));
}

/** Counters of WASM objects created, freed, and whose free() threw; allocated === freed + freeFailed when nothing is lost (used by tests). */
export const rasterStats = { allocated: 0, freed: 0, freeFailed: 0 };

/** Test seam: how WASM objects are freed (replaced in tests to make `free()` throw). */
export const rasterHooks = { free: (o: { free(): void }): void => o.free() };

/**
 * Frees a WASM object without ever throwing: a failing free() (resvg-wasm can report "recursive use of an
 * object detected" after a failed render) must not replace the render error that is already propagating.
 */
function safeFree(o: { free(): void }): void {
  try {
    rasterHooks.free(o);
    rasterStats.freed++;
  } catch {
    rasterStats.freeFailed++; // counted apart so a real leak is not hidden; the original outcome stands
  }
}

export interface RasterImage {
  width: number;
  height: number;
  /** RGBA, straight alpha; a copy, safe to keep. Empty unless `want` is "pixels". */
  pixels: Uint8Array;
  /** PNG-encoded bytes; a copy, safe to keep. Empty unless `want` is "png". */
  png: Uint8Array;
}

/**
 * Render an SVG string to a bitmap `width` pixels wide (height follows the aspect ratio).
 * Both the PNG bytes and the raw pixels are copied out so the WASM objects can be freed.
 */
export async function rasterise(svg: string, width: number, background: string | undefined, want: "png" | "pixels"): Promise<RasterImage> {
  checkWidth(width);
  const fontBuffers = await init();
  let resvg: InstanceType<typeof Resvg>;
  try {
    resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: width },
      background,
      font: {
        fontBuffers,
        loadSystemFonts: false,
        defaultFontFamily: FONT_FAMILY,
        sansSerifFamily: FONT_FAMILY,
        serifFamily: FONT_FAMILY,
        monospaceFamily: FONT_FAMILY,
      },
    });
  } catch (e) {
    throw new Error(`Invalid SVG, cannot rasterise: ${e instanceof Error ? e.message : String(e)}`);
  }
  rasterStats.allocated++;
  let rendered: ReturnType<typeof resvg.render> | undefined;
  try {
    if (resvg.width > 0) {
      const height = Math.ceil((width * resvg.height) / resvg.width);
      if (width * height > MAX_PIXELS) {
        throw new RangeError(
          `output of ${width}x${height} px exceeds the ${MAX_PIXELS / 1_000_000} megapixel limit; use a smaller width`,
        );
      }
    }
    rendered = resvg.render();
    rasterStats.allocated++;
    return {
      width: rendered.width,
      height: rendered.height,
      pixels: want === "pixels" ? rendered.pixels.slice() : new Uint8Array(0),
      png: want === "png" ? rendered.asPng().slice() : new Uint8Array(0),
    };
  } catch (e) {
    if (e instanceof RangeError) throw e;
    throw new Error(`Failed to rasterise SVG: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    if (rendered) safeFree(rendered);
    safeFree(resvg);
  }
}
