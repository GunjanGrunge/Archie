import { unzipSync, strFromU8 } from "fflate";

export interface DeckSlide {
  n: number;
  xml: string;
  text: string;
  pictures: number;
  /** Width / height of each picture as placed on the slide. */
  placedRatios: number[];
  /** Width / height of each embedded image file, in the same order. */
  mediaRatios: number[];
}

export interface Deck {
  slides: DeckSlide[];
  text: string;
}

const decode = (s: string): string =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Reads a .pptx buffer: slides in order with their text, pictures and picture proportions. */
export function readDeck(buf: Buffer): Deck {
  const files = unzipSync(new Uint8Array(buf));
  const names = Object.keys(files)
    .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
  const slides = names.map((name, i) => {
    const xml = strFromU8(files[name]);
    const text = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => decode(m[1])).join("\n");
    const rels = files[name.replace("slides/", "slides/_rels/") + ".rels"];
    const relXml = rels ? strFromU8(rels) : "";
    const pics = [...xml.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)].map((m) => m[0]);
    const placedRatios: number[] = [];
    const mediaRatios: number[] = [];
    for (const p of pics) {
      const ext = p.match(/<a:ext cx="(\d+)" cy="(\d+)"/);
      if (ext) placedRatios.push(Number(ext[1]) / Number(ext[2]));
      const rid = p.match(/r:embed="([^"]+)"/)?.[1];
      const target = rid && relXml.match(new RegExp(`Id="${rid}"[^>]*Target="\\.\\./media/([^"]+)"|Target="\\.\\./media/([^"]+)"[^>]*Id="${rid}"`));
      const media = target && (target[1] ?? target[2]);
      const img = media ? files[`ppt/media/${media}`] : undefined;
      if (img && img.length > 24) {
        const dv = new DataView(img.buffer, img.byteOffset, img.byteLength);
        mediaRatios.push(dv.getUint32(16) / dv.getUint32(20));
      }
    }
    return { n: i + 1, xml, text, pictures: pics.length, placedRatios, mediaRatios };
  });
  return { slides, text: slides.map((s) => s.text).join("\n") };
}
