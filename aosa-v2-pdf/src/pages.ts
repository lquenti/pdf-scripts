import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Element, ElementContent, Root } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toString } from "hast-util-to-string";
import type { Diagnostics } from "./error.ts";
import { volume } from "./volume.ts";

export type PageKind = "introduction" | "chapter" | "bibliography";

export interface Page {
  kind: PageKind;
  /** Chapter number, or undefined for the introduction and bibliography. */
  number: number | undefined;
  title: string;
  authors: string;
  /** File name without extension; also the id of the page in the book. */
  id: string;
  /** Path of the HTML file, relative to the source. */
  file: string;
  /** Everything after the title box. */
  content: ElementContent[];
}

const indexFile = "docs/en/index.html";

/** Read the title of the book and, in order, the pages of this volume. */
export async function readPages(
  sourceDir: string,
  diagnostics: Diagnostics,
): Promise<{ title: string; pages: Page[] }> {
  const index = await parse(sourceDir, indexFile);
  const title = clean(find(index, (node) => node.tagName === "h1"));
  const heading = find(index, (node) => node.properties.id === `aosa${volume}`);
  if (!title || !heading) {
    throw new Error(`${indexFile}:1: no list of chapters for volume ${volume}`);
  }

  // The first table after the heading lists the chapters.
  const start = heading.position?.start.offset ?? 0;
  const table = find(
    index,
    (node) =>
      node.tagName === "table" && (node.position?.start.offset ?? 0) > start,
  );
  const pages: Page[] = [];
  let expected = 1;
  for (const row of findAll(table, "tr")) {
    const line = row.position?.start.line ?? 1;
    const link = findAll(row, "a")[0];
    const href = String(link?.properties.href ?? "");
    const name = /^([\w-]+)\.html$/.exec(href)?.[1];
    if (!link || !name) {
      diagnostics.error(indexFile, line, "table row without a chapter");
      continue;
    }
    const numberText = clean(findAll(row, "td")[0]);
    const number = numberText ? Number.parseInt(numberText, 10) : undefined;
    if (number !== undefined && number !== expected++) {
      diagnostics.error(indexFile, line, `unexpected chapter ${numberText}`);
    }
    const kind =
      number !== undefined
        ? "chapter"
        : pages.length === 0
          ? "introduction"
          : "bibliography";
    pages.push(await readPage(sourceDir, name, kind, number, clean(link)));
  }
  return { title, pages };
}

async function readPage(
  sourceDir: string,
  name: string,
  kind: PageKind,
  number: number | undefined,
  linkTitle: string,
): Promise<Page> {
  const file = `docs/en/v${volume}/${name}.html`;
  const tree = await parse(sourceDir, file);
  const body = find(tree, (node) => node.tagName === "body");
  const box = body?.children.find(
    (node): node is Element => node.type === "element" && hasClass(node, "titlebox"),
  );
  const heading = find(box, (node) => node.tagName === "h1");
  if (!body || !box || !heading) {
    throw new Error(`${file}:1: no title box`);
  }
  // The heading has the title of the book in front of a line break.
  const lineBreak = heading.children.findIndex(
    (node) => node.type === "element" && node.tagName === "br",
  );
  const title = clean({ ...heading, children: heading.children.slice(lineBreak + 1) });
  return {
    kind,
    number,
    title: title || linkTitle,
    authors: clean(find(box, (node) => hasClass(node, "author"))),
    id: name,
    file,
    content: body.children.filter((node) => node !== box),
  };
}

async function parse(sourceDir: string, file: string): Promise<Root> {
  return fromHtml(await readFile(path.join(sourceDir, file), "utf8"));
}

export function hasClass(node: Element, name: string): boolean {
  const classes = node.properties.className;
  return Array.isArray(classes) && classes.includes(name);
}

function clean(node: Element | undefined): string {
  return node ? toString(node).replaceAll(/\s+/g, " ").trim() : "";
}

function find(
  node: Root | Element | undefined,
  test: (node: Element) => boolean,
): Element | undefined {
  for (const child of node?.children ?? []) {
    if (child.type !== "element") continue;
    const found = test(child) ? child : find(child, test);
    if (found) return found;
  }
  return undefined;
}

export function findAll(node: Root | Element | undefined, tagName: string): Element[] {
  const found: Element[] = [];
  for (const child of node?.children ?? []) {
    if (child.type !== "element") continue;
    if (child.tagName === tagName) found.push(child);
    found.push(...findAll(child, tagName));
  }
  return found;
}
