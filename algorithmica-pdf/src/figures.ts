import { existsSync } from "node:fs";
import path from "node:path";
import type { Diagnostics } from "./error.ts";
import type { Page } from "./pages.ts";

export interface FigureEntry {
  source: string;
  name: string;
}

const EXTENSIONS = new Map<string, string>([
  [".svg", ".pdf"],
  [".gif", ".png"],
  [".webp", ".png"],
  [".ppm", ".png"],
  [".png", ".png"],
  [".jpg", ".jpg"],
  [".jpeg", ".jpeg"],
]);

export class FigureRegistry {
  private readonly bySource = new Map<string, string>();
  private readonly byName = new Map<string, string>();
  readonly entries: FigureEntry[] = [];

  private readonly hpcDir: string;
  private readonly diagnostics: Diagnostics;

  constructor(hpcDir: string, diagnostics: Diagnostics) {
    this.hpcDir = hpcDir;
    this.diagnostics = diagnostics;
  }

  register(page: Page, raw: string, line: number): string | undefined {
    if (/^https?:\/\//i.test(raw) || raw.startsWith("//")) {
      this.diagnostics.error(page.file, line, `Remote image "${raw}" is not supported`);
      return undefined;
    }

    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
      this.diagnostics.error(page.file, line, `Unsupported image URL "${raw}"`);
      return undefined;
    }

    let url: URL;
    try {
      url = new URL(raw, `https://book.invalid${page.url}`);
    } catch {
      this.diagnostics.error(page.file, line, `Invalid image path "${raw}"`);
      return undefined;
    }

    let relative: string;
    try {
      relative = decodeURIComponent(url.pathname);
    } catch {
      this.diagnostics.error(page.file, line, `Invalid image path "${raw}"`);
      return undefined;
    }

    if (!relative.startsWith("/hpc/")) {
      this.diagnostics.error(page.file, line, `Image "${raw}" is outside the book`);
      return undefined;
    }

    const belowHpc = relative.slice("/hpc/".length);
    const source = path.resolve(this.hpcDir, ...belowHpc.split("/"));
    if (!existsSync(source)) {
      this.diagnostics.error(page.file, line, `Image file not found: ${source}`);
      return undefined;
    }

    const extension = path.extname(belowHpc).toLowerCase();
    const mapped = EXTENSIONS.get(extension);
    if (!mapped) {
      this.diagnostics.error(
        page.file,
        line,
        `Unsupported image extension "${extension}"`,
      );
      return undefined;
    }

    const name = `${belowHpc.slice(0, -extension.length).replaceAll("/", "-")}${mapped}`;
    const existingSource = this.byName.get(name);
    if (existingSource && existingSource !== source) {
      this.diagnostics.error(
        page.file,
        line,
        `Image name "${name}" is also used by ${existingSource}`,
      );
    } else if (!existingSource) {
      this.byName.set(name, source);
    }

    if (!this.bySource.has(source)) {
      this.bySource.set(source, name);
      this.entries.push({ source, name });
    }

    return name;
  }
}
