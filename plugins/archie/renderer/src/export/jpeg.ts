import jpeg from "jpeg-js";
import { defaultWidth, rasterise } from "./raster.js";

/** Rasterise an SVG to JPEG on an opaque white background (width default: twice the native width, at least 2400; quality default 90). */
export async function toJpeg(svg: string, opts: { width?: number; quality?: number } = {}): Promise<Buffer> {
  const quality = opts.quality ?? 90;
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw new RangeError(`quality must be an integer from 1 to 100, got ${quality}`);
  }
  const img = await rasterise(svg, opts.width ?? defaultWidth(svg), "#ffffff", "pixels");
  const encoded = jpeg.encode({ data: Buffer.from(img.pixels), width: img.width, height: img.height }, quality);
  return Buffer.from(encoded.data);
}
