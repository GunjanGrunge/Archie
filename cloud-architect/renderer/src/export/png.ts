import { rasterise } from "./raster.js";

/** Rasterise an SVG to PNG, `opts.width` pixels wide (default 2400, transparent where the SVG is). */
export async function toPng(svg: string, opts: { width?: number } = {}): Promise<Buffer> {
  const img = await rasterise(svg, opts.width ?? 2400, undefined, "png");
  return Buffer.from(img.png);
}
