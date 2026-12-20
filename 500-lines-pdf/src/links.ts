import type { Element, ElementContent } from "hast";
import { toString } from "hast-util-to-string";
import type { Diagnostics } from "./error.ts";
import { findAll, type Page } from "./pages.ts";
import { folder } from "./source.ts";

const website = `https://aosabook.org/en/${folder}/`;

export type Target =
  | { kind: "external"; href: string }
  | { kind: "internal"; id: string };

/** Knows every anchor of the book, so links can be checked and resolved. */
export class LinkIndex {
  private readonly pages = new Map<string, Page>();
  private readonly anchors = new Set<string>();
  /** Ids of headings by page and text, for links whose own anchor is missing. */
  private readonly headings = new Map<string, string>();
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
        if (!link.properties.href) continue;
        const target = this.resolve(page, link, true);
        if (target?.kind === "internal") this.used.add(target.id);
      }
    }
  }

  isUsed(id: string): boolean {
    return this.used.has(id);
  }

  /** Returns undefined if the link is broken, after a warning. */
  resolve(page: Page, link: Element, silent = false): Target | undefined {
    const href = String(link.properties.href ?? "");
    const warn = (message: string) => {
      if (!silent) {
        this.diagnostics.warn(page.file, link.position?.start.line ?? 1, message);
      }
    };
    if (/^(https?|mailto|git):/.test(href)) return { kind: "external", href };

    const [file, anchor] = href.split("#");
    const targetPage = file ? this.pages.get(file.replace(/\.html$/, "")) : page;
    if (!targetPage) {
      warn(`${href} is not part of this book; linked to the website`);
      return { kind: "external", href: new URL(href, website).href };
    }
    if (!anchor) return { kind: "internal", id: targetPage.id };
    const id = anchorId(targetPage, anchor);
    if (this.anchors.has(id)) return { kind: "internal", id };

    const heading = this.headings.get(headingKey(targetPage, link));
    if (heading) {
      warn(`no anchor for ${href}; linked to the section with that title`);
      return { kind: "internal", id: heading };
    }
    warn(`broken link ${href}; printed as plain text`);
    return undefined;
  }

  private collect(page: Page, nodes: ElementContent[]): void {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      const name = anchorName(node);
      if (name) {
        const id = anchorId(page, name);
        if (this.anchors.has(id)) {
          this.diagnostics.warn(
            page.file,
            node.position?.start.line ?? 1,
            `second element with the id ${name}`,
          );
        }
        this.anchors.add(id);
        const key = headingKey(page, node);
        if (/^h[2-4]$/.test(node.tagName) && !this.headings.has(key)) {
          this.headings.set(key, id);
        }
      }
      this.collect(page, node.children);
    }
  }
}

/** The name that links use for an element, if it has one. */
export function anchorName(node: Element): string | undefined {
  const name = node.properties.id ?? (node.tagName === "a" ? node.properties.name : undefined);
  return name ? String(name) : undefined;
}

export function anchorId(page: Page, anchor: string): string {
  return `${page.id}--${anchor}`;
}

function headingKey(page: Page, node: Element): string {
  return `${page.id} ${toString(node).replaceAll(/\s+/g, " ").trim()}`;
}
