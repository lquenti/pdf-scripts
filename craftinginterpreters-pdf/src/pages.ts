import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Paragraph, Root } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { Diagnostics } from "./error.ts";
import { readTableOfContents } from "./toc.ts";

export type PageKind = "front" | "part" | "chapter" | "appendix";

/** A place in a chapter where a code snippet is inserted. */
export interface CodeTag {
  page: Page;
  name: string;
  /** Position among the snippets of the page. */
  index: number;
  before: number;
  after: number;
  showLocation: boolean;
}

export interface Page {
  title: string;
  /** File name without extension; also the id of the page in the book. */
  id: string;
  /** Path of the Markdown file, relative to the source. */
  file: string;
  kind: PageKind;
  numbered: boolean;
  /** Position in the whole book, which orders snippets across chapters. */
  ordinal: number;
  markdown: string;
  tree: Root;
  tags: Map<string, CodeTag>;
}

// These two pages are website templates without any text of their own.
const TITLE_PAGE = "Crafting Interpreters";
const CONTENTS_PAGE = "Table of Contents";

const parser = unified().use(remarkParse).use(remarkGfm);

/** Read every page of the book in order. */
export async function readPages(
  sourceDir: string,
  diagnostics: Diagnostics,
): Promise<{ title: string; pages: Page[] }> {
  const toc = await readTableOfContents(sourceDir);
  const pages: Page[] = [];
  let ordinal = 0;

  async function add(title: string, kind: PageKind, numbered: boolean) {
    ordinal += 1;
    if (title === TITLE_PAGE || title === CONTENTS_PAGE) return;
    const id = fileName(title);
    const file = `book/${id}.md`;
    const markdown = await readFile(path.join(sourceDir, file), "utf8");
    const page: Page = {
      title,
      id,
      file,
      kind,
      numbered,
      ordinal,
      markdown,
      tree: parser.parse(markdown),
      tags: new Map(),
    };
    readTags(page, diagnostics);
    pages.push(page);
  }

  for (const [part, titles] of toc) {
    const back = part === "Backmatter";
    if (part) await add(part, "part", !back);
    for (const title of titles) {
      await add(title, part ? (back ? "appendix" : "chapter") : "front", !!part);
    }
  }
  return { title: TITLE_PAGE, pages };
}

/** The same rule as the website's, so links to pages and headings match. */
export function fileName(title: string): string {
  return title
    .toLowerCase()
    .replaceAll(" ", "-")
    .replaceAll(/[,.?!:'/"()]/g, "");
}

/** The snippet name if a paragraph is a `^code` line, with its options. */
export function codeLine(
  node: Paragraph,
): { name: string; options: string[] } | undefined {
  const match = /^\^code ([-a-z0-9]+)(?: \(([^)]+)\))?$/.exec(toString(node));
  return match
    ? { name: match[1], options: match[2]?.split(", ") ?? [] }
    : undefined;
}

function readTags(page: Page, diagnostics: Diagnostics): void {
  for (const node of page.tree.children) {
    if (node.type !== "paragraph") continue;
    const code = codeLine(node);
    if (!code) continue;
    const line = node.position?.start.line ?? 1;
    const tag: CodeTag = {
      page,
      name: code.name,
      index: page.tags.size,
      before: 0,
      after: 0,
      showLocation: true,
    };
    for (const option of code.options) {
      const count = /^(\d+) (before|after)$/.exec(option);
      if (option === "no location") tag.showLocation = false;
      else if (count) tag[count[2] as "before" | "after"] = Number(count[1]);
      else diagnostics.error(page.file, line, `unknown option "${option}"`);
    }
    if (page.tags.has(tag.name)) {
      diagnostics.error(page.file, line, `snippet "${tag.name}" appears twice`);
    }
    page.tags.set(tag.name, tag);
  }
}
