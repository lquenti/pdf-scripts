import type { Diagnostics } from "./error.ts";
import type { Page } from "./pages.ts";

export interface PageHeading {
  line: number;
  id: string;
}

export type ResolvedLink =
  | { kind: "internal"; id: string }
  | { kind: "external"; href: string }
  | { kind: "text" };

export class SiteIndex {
  private readonly pagesByUrl = new Map<string, Page>();
  private readonly ids = new Set<string>();

  private readonly diagnostics: Diagnostics;

  constructor(diagnostics: Diagnostics) {
    this.diagnostics = diagnostics;
  }


  addPage(page: Page): void {
    this.pagesByUrl.set(normalizePath(page.url), page);
    for (const alias of page.aliases) {
      this.pagesByUrl.set(normalizePath(alias), page);
    }
    this.ids.add(page.id);
  }

  addHeading(page: Page, heading: PageHeading): void {
    if (this.ids.has(heading.id)) {
      this.diagnostics.error(
        page.file,
        heading.line,
        `Duplicate heading id "${heading.id}"`,
      );
      return;
    }
    this.ids.add(heading.id);
  }

  hasId(id: string): boolean {
    return this.ids.has(id);
  }

  resolve(raw: string, page: Page, line: number): ResolvedLink {
    const target = raw.trim();

    if (target === "") {
      return { kind: "internal", id: page.id };
    }

    if (target.startsWith("#")) {
      return this.resolveFragment(page, target.slice(1), raw, line);
    }

    if (/^https?:\/\//i.test(target)) {
      let url: URL;
      try {
        url = new URL(target);
      } catch {
        this.diagnostics.error(page.file, line, `Invalid URL "${raw}"`);
        return { kind: "text" };
      }
      if (
        url.hostname.toLowerCase() === "en.algorithmica.org" &&
        (url.pathname === "/hpc" || url.pathname.startsWith("/hpc/"))
      ) {
        return this.resolvePath(url.pathname, url.hash.slice(1), raw, page, line);
      }
      return { kind: "external", href: target };
    }

    if (target.startsWith("//")) {
      return { kind: "external", href: target };
    }

    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) {
      this.diagnostics.error(page.file, line, `Unsupported link target "${raw}"`);
      return { kind: "text" };
    }

    let url: URL;
    try {
      url = new URL(target, `https://book.invalid${page.url}`);
    } catch {
      this.diagnostics.error(page.file, line, `Invalid link target "${raw}"`);
      return { kind: "text" };
    }

    return this.resolvePath(url.pathname, url.hash.slice(1), raw, page, line);
  }

  private resolveFragment(
    page: Page,
    rawFragment: string,
    raw: string,
    line: number,
  ): ResolvedLink {
    const fragment = decodeFragment(rawFragment);
    if (fragment === "") {
      return { kind: "internal", id: page.id };
    }

    const id = `${page.id}--${fragment}`;
    if (this.ids.has(id)) {
      return { kind: "internal", id };
    }

    this.diagnostics.warn(
      page.file,
      line,
      `link target "${raw}" has a fragment that is not in this page`,
    );
    return { kind: "internal", id: page.id };
  }

  private resolvePath(
    pathname: string,
    rawFragment: string,
    raw: string,
    page: Page,
    line: number,
  ): ResolvedLink {
    const normalized = normalizePath(pathname);
    if (normalized === "/hpc/") {
      this.diagnostics.warn(
        page.file,
        line,
        `link target "${raw}" points at the book front page`,
      );
      return { kind: "text" };
    }

    const target = this.pagesByUrl.get(normalized);
    if (!target) {
      this.diagnostics.warn(
        page.file,
        line,
        `link target "${raw}" is not a page in the book`,
      );
      return { kind: "text" };
    }

    const fragment = decodeFragment(rawFragment);
    if (fragment === "") {
      return { kind: "internal", id: target.id };
    }

    const id = `${target.id}--${fragment}`;
    if (this.ids.has(id)) {
      return { kind: "internal", id };
    }

    this.diagnostics.warn(
      page.file,
      line,
      `link target "${raw}" has a fragment that is not in the target page`,
    );
    return { kind: "internal", id: target.id };
  }
}

function normalizePath(raw: string): string {
  let value = raw.trim();
  const hash = value.indexOf("#");
  if (hash !== -1) {
    value = value.slice(0, hash);
  }
  const query = value.indexOf("?");
  if (query !== -1) {
    value = value.slice(0, query);
  }
  if (!value.startsWith("/")) {
    value = `/${value}`;
  }
  if (!value.endsWith("/")) {
    value = `${value}/`;
  }
  return value;
}

function decodeFragment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
