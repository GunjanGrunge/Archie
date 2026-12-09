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
  "C:\\Windows\\Fonts\\msyh.ttc",
  "C:\\Windows\\Fonts\\YuGothR.ttc",
  "C:\\Windows\\Fonts\\malgun.ttf",
  "/mnt/c/Windows/Fonts/msyh.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
  "/System/Library/Fonts/PingFang.ttc",
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
];

let ready: Promise<Uint8Array[]> | undefined;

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

/** Initialise the resvg WASM once (from node_modules, no network) and load fonts once. */
function init(): Promise<Uint8Array[]> {
  const p = (ready ??= (async () => {
    const wasm = readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm"));
    await initWasm(wasm);
    return loadFonts();
  })());
  p.catch(() => {
    if (ready === p) ready = undefined;
  });
  return p;
}

export function checkWidth(width: number): void {
  if (!Number.isInteger(width) || width <= 0) {
    throw new RangeError(`width must be a positive integer, got ${width}`);
  }
}

export interface RasterImage {
  width: number;
  height: number;
  /** RGBA, straight (non-premultiplied) alpha. */
  pixels: Uint8Array;
  png: () => Uint8Array;
}

/** Render an SVG string to a bitmap `width` pixels wide (height follows the aspect ratio). */
export async function rasterise(svg: string, width: number, background?: string): Promise<RasterImage> {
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
  const r = resvg.render();
  return { width: r.width, height: r.height, pixels: r.pixels, png: () => r.asPng() };
}
