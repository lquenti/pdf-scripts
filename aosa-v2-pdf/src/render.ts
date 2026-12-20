import path from "node:path";
import type { Element, ElementContent } from "hast";
import { toString } from "hast-util-to-string";
import rehypeStringify from "rehype-stringify";
import { unified } from "unified";
import type { Diagnostics } from "./error.ts";
import { element, text } from "./html.ts";
import { imageWidth } from "./images.ts";
import { anchorId, headingNumber, sectionId, type LinkIndex } from "./links.ts";
import { findAll, hasClass, type Page } from "./pages.ts";
import { smarten, smartText } from "./typography.ts";

export interface Context {
  sourceDir: string;
  links: LinkIndex;
  diagnostics: Diagnostics;
}

// Attributes that only matter on the website.
const ignoredAttributes = new Set(["id", "className", "alt", "width", "cellPadding"]);
const attributes: Record<string, string[]> = {
  a: ["href"],
  img: ["src"],
  td: ["align", "colSpan"],
  th: ["colSpan"],
  p: ["align"],
  span: ["style"],
};
const classes: Record<string, string[]> = {
  p: ["continue", "boxtitle", "bibitem"],
  code: ["url"],
  sup: ["footnote"],
  td: ["center"],
  th: ["center"],
  div: [
    "sect", "subsect", "subsubsect", "figure", "table", "box", "footnotes",
    "row", "col-6", "span9", "offset2",
  ],
};
/** Elements that Pandoc reads as they are. */
const plain = new Set(
  "em strong ul ol dl dt dd blockquote br sup cite".split(" "),
);

const stringifier = unified().use(rehypeStringify);

export async function renderPage(page: Page, context: Context): Promise<string> {
  const { diagnostics, links, sourceDir } = context;
  const notes = new Map<string, Element>();
  const usedNotes = new Set<string>();
  const line = (node: ElementContent) => node.position?.start.line ?? 1;
  const fail = (node: ElementContent, message: string) =>
    diagnostics.error(page.file, line(node), message);

  collectNotes(page.content);
  const root = { children: page.content };
  markMath(root.children);
  smarten(root);
  const body = await renderAll(page.content);
  const noteBlocks: ElementContent[] = [];
  for (const [id, note] of notes) {
    if (!usedNotes.has(id)) fail(note, `nothing refers to footnote ${id}`);
    noteBlocks.push(
      element("div", { className: ["note"], id: anchorId(page, id) }, await renderAll(note.children)),
    );
  }
  return stringifier.stringify({ type: "root", children: [...body, ...noteBlocks] });

  async function renderAll(nodes: ElementContent[]): Promise<ElementContent[]> {
    // Comments are the only other kind of node in parsed HTML.
    const out: ElementContent[] = [];
    for (const node of nodes) {
      if (node.type === "text") out.push(node);
      else if (node.type === "element") out.push(...(await render(node)));
    }
    return out;
  }

  async function render(node: Element): Promise<ElementContent[]> {
    const { tagName } = node;
    check(node);
    const inside = () => renderAll(node.children);

    if (hasClass(node, "footnotes")) return [];
    if (hasClass(node, "footnote")) return [noteMark(node)];
    if (plain.has(tagName)) {
      return [element(tagName, {}, [...anchor(node), ...(await inside())])];
    }

    switch (tagName) {
      case "h2":
      case "h3":
      case "h4":
        return heading(node, await inside());
      case "p": {
        const children = await inside();
        if (children.every(isBlank)) return [];
        const start = hasClass(node, "continue") ? [element("span", { className: ["continue"] }, [])] : [];
        return [element("p", {}, [...start, ...anchor(node), ...children])];
      }
      case "li":
        return [element("li", {}, [...anchor(node), ...(await inside())])];
      case "a":
        return link(node);
      case "code":
        return code(node);
      case "pre":
        return [codeBlock(node)];
      case "img":
        return [await figure(node, [node])];
      case "figure":
        return [await figure(node, node.children)];
      case "small":
        return inside();
      case "table": {
        const caption = node.children.find(
          (child): child is Element => child.type === "element" && child.tagName === "caption",
        );
        const rendered = await table(node);
        if (!caption && !node.properties.id) return [rendered];
        return [
          element("div", { className: ["figure"] }, [
            ...anchor(node),
            ...(caption ? [captionElement(await renderAll(caption.children))] : []),
            rendered,
          ]),
        ];
      }
      case "span":
        if (node.properties.style === "text-decoration: overline;") {
          return [element("span", { className: ["overline"] }, await inside())];
        }
        if (node.properties.dataMath !== undefined) {
          return [element("span", { className: ["formula"] }, node.children)];
        }
        break;
      case "div":
        if (hasClass(node, "figure") || hasClass(node, "table")) {
          return [await figure(node, node.children)];
        }
        if (hasClass(node, "box")) {
          return [element("div", { className: ["box"] }, await box(node))];
        }
        // The other divs only group their content.
        return passAnchor(node, await inside());
    }
    fail(node, `unknown element <${tagName}>`);
    return [];
  }

  /** Every attribute and class must be known, so that nothing gets lost unnoticed. */
  function check(node: Element): void {
    for (const [name, value] of Object.entries(node.properties)) {
      const known = attributes[node.tagName]?.includes(name) || name === "dataMath";
      if (!ignoredAttributes.has(name) && !known) {
        fail(node, `unknown attribute ${name}="${String(value)}" on <${node.tagName}>`);
      }
    }
    for (const name of (node.properties.className as string[] | undefined) ?? []) {
      if (!classes[node.tagName]?.includes(name)) {
        fail(node, `unknown class "${name}" on <${node.tagName}>`);
      }
    }
  }

  // Anchors and headings

  function anchor(node: Element): Element[] {
    const id = node.properties.id && anchorId(page, String(node.properties.id));
    return id && links.isUsed(id) ? [element("span", { className: ["anchor"], id }, [])] : [];
  }

  /** Put the anchor of a group on its first block. */
  function passAnchor(node: Element, children: ElementContent[]): ElementContent[] {
    const marks = anchor(node);
    const first = children.find((child) => child.type === "element");
    if (marks.length > 0 && first?.type === "element") first.children.unshift(...marks);
    return children;
  }

  function heading(node: Element, children: ElementContent[]): Element[] {
    const numbered = headingNumber(node);
    if (!numbered) return [element(node.tagName, {}, [...anchor(node), ...children])];
    const parts = numbered.number.split(".").map(Number);
    if (parts[0] !== page.number || parts.length !== Number(node.tagName[1])) {
      fail(node, `unexpected section number ${numbered.number}`);
    }
    // LaTeX prints the number itself.
    const first = children[0];
    if (first?.type === "text" && first.value.length >= numbered.length) {
      children[0] = text(first.value.slice(numbered.length));
    } else {
      fail(node, "cannot separate the section number from the title");
    }
    return [
      element(
        node.tagName,
        { id: sectionId(page, numbered.number), dataNumber: String(parts.at(-1)) },
        [...anchor(node), ...children],
      ),
    ];
  }

  // Footnotes

  function collectNotes(nodes: ElementContent[]): void {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      if (hasClass(node, "footnotes")) {
        for (const item of findAll(node, "li")) notes.set(String(item.properties.id), item);
      } else collectNotes(node.children);
    }
  }

  function noteMark(node: Element): Element {
    const id = String(findAll(node, "a")[0]?.properties.href ?? "").slice(1);
    if (!notes.has(id)) fail(node, `no footnote ${id}`);
    const repeated = usedNotes.has(id);
    usedNotes.add(id);
    return element(
      "span",
      { className: ["noteref"], dataNote: anchorId(page, id), dataRepeated: repeated ? "yes" : "no" },
      [],
    );
  }

  // Links and inline code

  async function link(node: Element): Promise<ElementContent[]> {
    const children = await renderAll(node.children);
    const target = links.resolve(page, node);
    if (!target) return children;
    if (target.kind === "image") {
      fail(node, "link to an image outside a figure");
      return children;
    }
    if (target.kind === "external") return [element("a", { href: target.href }, children)];
    return [
      element("a", { href: `#${target.id}`, dataPage: target.page ? "yes" : "no" }, children),
    ];
  }

  async function code(node: Element): Promise<ElementContent[]> {
    const value = toString(node);
    if (hasClass(node, "url") && /^\w+:\/\//.test(value)) {
      return [element("a", { href: value }, [text(value)])];
    }
    // Pandoc keeps no markup inside code, so the code goes inside the markup.
    const out: ElementContent[] = [];
    for (const child of node.children) {
      if (child.type === "text") out.push(element("code", {}, [child]));
      else if (child.type === "element") {
        const inner = { ...child, children: [element("code", {}, child.children)] };
        out.push(...(await render(inner)));
      }
    }
    return out;
  }

  // Blocks

  function codeBlock(node: Element): Element {
    if (node.children.some((child) => child.type !== "text")) {
      fail(node, "markup inside a code block");
    }
    const lines = toString(node).split("\n").map(expandTabs);
    while (lines.length > 0 && lines[0] === "") lines.shift();
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    // Pandoc drops one newline at each end.
    return element("pre", {}, [text(`\n${lines.join("\n")}\n`)]);
  }

  async function box(node: Element): Promise<ElementContent[]> {
    const out: ElementContent[] = [];
    for (const child of node.children) {
      const title = child.type === "element" && hasClass(child, "boxtitle");
      if (title) out.push(element("div", { className: ["boxtitle"] }, await renderAll(child.children)));
      else out.push(...(await renderAll([child])));
    }
    return out;
  }

  /** Images, tables or code with a caption. The caption contains its number already. */
  async function figure(node: Element, children: ElementContent[]): Promise<Element> {
    const out: ElementContent[] = [...anchor(node)];
    const images: Element[] = [];
    for (const child of children) {
      if (isBlank(child) || child.type === "comment") continue;
      if (child.type !== "element") {
        fail(child, "text outside the caption of a figure");
        continue;
      }
      const inner = child.tagName === "a" ? child.children.find((part) => !isBlank(part)) : undefined;
      if (child.tagName === "img") images.push(await image(child, child));
      else if (inner?.type === "element" && inner.tagName === "img") {
        // The website shows a small version that links to the full one.
        const target = links.resolve(page, child);
        images.push(await image(inner, inner, target?.kind === "image" ? target.src : undefined));
      } else if (child.tagName === "p" || child.tagName === "figcaption") {
        flush();
        out.push(captionElement(await renderAll(child.children)));
      } else if (child.tagName === "table" || child.tagName === "pre") {
        check(child);
        out.push(...(await render(child)));
      } else fail(child, `unexpected <${child.tagName}> in a figure`);
    }
    flush();
    return element("div", { className: ["figure"] }, out);

    function flush(): void {
      if (images.length > 0) out.push(element("p", {}, images.splice(0)));
    }
  }

  function captionElement(children: ElementContent[]): Element {
    return element("div", { className: ["caption"] }, [element("p", {}, children)]);
  }

  /** The size stays that of the image on the page, even if the full version is used. */
  async function image(node: Element, shown: Element, full?: string): Promise<Element> {
    const shownFile = path.resolve(sourceDir, path.dirname(page.file), String(shown.properties.src));
    const file = full ? path.resolve(sourceDir, path.dirname(page.file), full) : shownFile;
    const root = path.join(sourceDir, "docs", "images");
    let width = 0;
    try {
      width = await imageWidth(shownFile);
      if (full) await imageWidth(file);
    } catch (error) {
      fail(node, (error as Error).message);
    }
    return element(
      "img",
      { src: path.join("images", path.relative(root, file)), dataPixels: String(width) },
      [],
    );
  }

  async function table(node: Element): Promise<Element> {
    const rows: { cells: Element[]; isHead: boolean }[] = [];
    for (const row of findAll(node, "tr")) {
      const cells: Element[] = [];
      let rule = true;
      for (const cell of row.children) {
        if (cell.type !== "element") continue;
        check(cell);
        // A row with nothing but a horizontal rule is decoration.
        rule &&= findAll(cell, "hr").length > 0 && toString(cell).trim() === "";
        const children = await renderAll(
          cell.children.filter((child) => child.type !== "element" || child.tagName !== "hr"),
        );
        const first = children.find((child) => !isBlank(child));
        if (first?.type === "element" && first.tagName === "br") children.splice(children.indexOf(first), 1);
        cells.push(
          element(
            cell.tagName,
            {
              colSpan: cell.properties.colSpan,
              align: hasClass(cell, "center") ? "center" : cell.properties.align,
            },
            children,
          ),
        );
      }
      if (cells.length > 0 && !rule) {
        rows.push({ cells, isHead: cells.every((cell) => cell.tagName === "th") });
      }
    }

    // Some rows have superfluous empty cells at the end.
    const span = (cell: Element) => Number(cell.properties.colSpan ?? 1);
    const total = (cells: Element[]) => cells.reduce((sum, cell) => sum + span(cell), 0);
    let columns = 0;
    for (const row of rows) {
      const last = row.cells.findLastIndex((cell) => !cell.children.every(isBlank));
      columns = Math.max(columns, total(row.cells.slice(0, last + 1)));
    }
    for (const row of rows) {
      while (total(row.cells) > columns) row.cells.pop();
      while (total(row.cells) < columns) row.cells.push(element("td", {}, []));
    }

    const inHead = findAll(node, "thead").flatMap((head) => findAll(head, "tr")).length;
    let heads = inHead;
    if (heads === 0) while (heads < rows.length - 1 && rows[heads].isHead) heads += 1;
    const section = (tagName: string, part: typeof rows) =>
      element(tagName, {}, part.map((row) => element("tr", {}, row.cells.map((cell) =>
        // Headings further down have no own section, so they are only set in bold.
        tagName === "tbody" && cell.tagName === "th"
          ? element("td", cell.properties, [element("strong", {}, cell.children)])
          : cell))));
    return element("table", {}, [
      ...(heads > 0 ? [section("thead", rows.slice(0, heads))] : []),
      section("tbody", rows.slice(heads)),
    ]);
  }
}

function isBlank(node: ElementContent): boolean {
  return node.type === "text" && node.value.trim() === "";
}

function expandTabs(line: string): string {
  let out = "";
  for (const char of line) {
    out += char === "\t" ? " ".repeat(8 - (out.length % 8)) : char;
  }
  return out.trimEnd();
}

/**
 * The website runs MathJax on text between dollar signs. Only text with a TeX
 * command in it is a formula; other dollar signs are just that.
 */
function markMath(nodes: ElementContent[]): void {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (node.type === "element" && node.tagName !== "code" && node.tagName !== "pre") {
      markMath(node.children);
    }
    if (node.type !== "text") continue;
    const start = node.value.indexOf("$");
    const end = node.value.indexOf("$", start + 1);
    const formula = node.value.slice(start + 1, end);
    if (start < 0 || end < 0 || !/\\[a-z]/.test(formula)) continue;
    const parts: ElementContent[] = [
      text(node.value.slice(0, start)),
      element("span", { dataMath: "" }, [text(formula)]),
      text(node.value.slice(end + 1)),
    ];
    nodes.splice(index, 1, ...parts);
    index += 1;
  }
}

export function titleElement(page: Page): string {
  const heading = element(
    "h1",
    { id: page.id, className: [page.kind], dataAuthors: smartText(page.authors) },
    [text(smartText(page.title))],
  );
  return stringifier.stringify({ type: "root", children: [heading] });
}
