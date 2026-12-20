import { readFile } from "node:fs/promises";
import path from "node:path";

/** Width in pixels of a PNG or JPEG file. */
export async function imageWidth(file: string): Promise<number> {
  const data = await readFile(file);
  if (data.toString("latin1", 1, 4) === "PNG") return data.readUInt32BE(16);
  if (data.readUInt16BE(0) === 0xffd8) {
    let at = 2;
    while (at + 9 < data.length) {
      const marker = data[at + 1];
      // The frame header holds the size; C4, C8 and CC are something else.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return data.readUInt16BE(at + 7);
      }
      at += 2 + data.readUInt16BE(at + 2);
    }
  }
  throw new Error(`cannot read the size of ${path.basename(file)}`);
}
