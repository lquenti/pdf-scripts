import type { ElementContent } from "hast";
import { toString } from "hast-util-to-string";
import type { Diagnostics } from "./error.ts";
import { findAll, type Page } from "./pages.ts";
import { volume } from "./volume.ts";

const website = `https://aosabook.org/en/v${volume}/`;

export type Target =
  | { kind: "external"; href: string }
  /** `page` is false where a page number would only be noise. */
  | { kind: "internal"; id: string; page: boolean }
  | { kind: "image"; src: string };

/** Knows every anchor of the volume, so links can be checked and resolved. */
export class LinkIndex {
  private readonly pages = new Map<string, Page>();
  private readonly anchors = new Set<string>();
  /** Ids of numbered headings, for links whose own anchor is missing. */
  private readonly sections = new Map<string, string>();
  private readonly used = new Set<string>();
  private readonly diagnostics: Diagnostics;

  constructor(pages: Page[], diagnostics: Diagnostics) {
    this.diagnostics = diagnostics;
    for (const page of pages) {
      this.pages.set(page.id, page);
      this.collect(page, page.content);
    }
    // Resolve all links once, so that only anchors in use get a label.
    for (const page of pages) {
      for (const link of findAll({ type: "root", children: page.content }, "a")) {
        const target = this.resolve(page, link, true);
        if (target?.kind === "internal") this.used.add(target.id);
      }
    }
  }

  isUsed(id: string): boolean {
    return this.used.has(id);
  }

  /** Returns undefined if the link is broken, after a warning. */
  resolve(
    page: Page,
    link: ElementContent & { type: "element" },
    silent = false,
  ): Target | undefined {
    const href = String(link.properties.href ?? "");
    const warn = (message: string) => {
      if (!silent) {
        this.diagnostics.warn(page.file, link.position?.start.line ?? 1, message);
      }
    };
    if (/^(https?|mailto|git):/.test(href)) return { kind: "external", href };
    if (/\.(png|jpg)$/.test(href)) return { kind: "image", src: href };

    const [file, anchor] = href.split("#");
    const targetPage = file ? this.pages.get(file.replace(/\.html$/, "")) : page;
    if (!targetPage) {
      warn(`${href} is not part of this volume; linked to the website`);
      return { kind: "external", href: new URL(href, website).href };
    }
    const withPage = targetPage.kind !== "bibliography";
    if (!anchor) return { kind: "internal", id: targetPage.id, page: withPage };
    const [first, ...others] = anchor.split(",");
    const id = anchorId(targetPage, first);
    if (others.length > 0) warn(`${href} has several anchors; linked to the first`);
    if (this.anchors.has(id)) return { kind: "internal", id, page: withPage };

    const number = /^Section (\d+(?:\.\d+)+)$/.exec(
      toString(link).replaceAll(/\s+/g, " ").trim(),
    )?.[1];
    const section = number && this.sections.get(number);
    if (section) {
      warn(`no anchor for ${href}; linked to the section with that number`);
      return { kind: "internal", id: section, page: true };
    }
    warn(`broken link ${href}; printed as plain text`);
    return undefined;
  }

  private collect(page: Page, nodes: ElementContent[]): void {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      if (node.properties.id) {
        const id = anchorId(page, String(node.properties.id));
        if (this.anchors.has(id)) {
          this.diagnostics.warn(
            page.file,
            node.position?.start.line ?? 1,
            `second element with the id ${String(node.properties.id)}`,
          );
        }
        this.anchors.add(id);
      }
      const heading = headingNumber(node);
      if (heading) this.sections.set(heading.number, sectionId(page, heading.number));
      this.collect(page, node.children);
    }
  }
}

export function anchorId(page: Page, anchor: string): string {
  return `${page.id}--${anchor}`;
}

export function sectionId(page: Page, number: string): string {
  return `${page.id}--section-${number}`;
}

/** The number that the source prints in front of a heading, if any. */
export function headingNumber(
  node: ElementContent,
): { number: string; length: number } | undefined {
  if (node.type !== "element" || !/^h[2-4]$/.test(node.tagName)) return undefined;
  const match = /^\s*(\d+(?:\.\d+)+)\.?\s+/.exec(toString(node));
  return match ? { number: match[1], length: match[0].length } : undefined;
}
