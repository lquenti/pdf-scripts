import type { Page } from "./pages.ts";

/** Knows every page and heading, so links between them can be checked. */
export class LinkIndex {
  private readonly targets = new Set<string>();

  addPage(page: Page): void {
    this.targets.add(page.id);
  }

  /** Register a heading and return its id in the book. */
  addHeading(page: Page, anchor: string): string {
    const id = headingId(page.id, anchor);
    if (this.targets.has(id)) {
      throw new Error(`two headings with the anchor "${anchor}"`);
    }
    this.targets.add(id);
    return id;
  }

  /** The address to use in the book, or undefined for a broken link. */
  resolve(page: Page, href: string): string | undefined {
    if (/^(https?|mailto):/.test(href)) return href;
    const [file, anchor] = href.split("#");
    const pageId = file === "" ? page.id : file.replace(/\.html$/, "");
    const id = anchor ? headingId(pageId, anchor) : pageId;
    return this.targets.has(id) ? `#${id}` : undefined;
  }
}

function headingId(pageId: string, anchor: string): string {
  return `${pageId}--${anchor}`;
}
