import { readFile } from "node:fs/promises";
import path from "node:path";

/** Pixel width of a PNG file below `site/`. */
export async function pngWidth(
  sourceDir: string,
  src: string,
): Promise<number> {
  const data = await readFile(path.join(sourceDir, "site", src));
  if (data.toString("latin1", 1, 4) !== "PNG") {
    throw new Error(`${src} is not a PNG file`);
  }
  return data.readUInt32BE(16);
}
