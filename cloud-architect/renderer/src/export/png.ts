import { defaultWidth, rasterise } from "./raster.js";

/**
 * Rasterise an SVG to PNG, `opts.width` pixels wide (transparent where the SVG is). Without a width the
 * picture is twice the SVG's native width, at least 2400 px (see `defaultWidth`).
 */
export async function toPng(svg: string, opts: { width?: number } = {}): Promise<Buffer> {
  const img = await rasterise(svg, opts.width ?? defaultWidth(svg), undefined, "png");
  return Buffer.from(img.png);
}
