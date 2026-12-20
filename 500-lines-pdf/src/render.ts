import path from "node:path";
import type { Element, ElementContent } from "hast";
import { toString } from "hast-util-to-string";
import rehypeStringify from "rehype-stringify";
import { unified } from "unified";
import { codeText } from "./code.ts";
import type { Diagnostics } from "./error.ts";
import { element, text } from "./html.ts";
import { imageWidth } from "./images.ts";
import { anchorId, anchorName, type LinkIndex } from "./links.ts";
import { parseFormula } from "./math.ts";
import { findAll, hasClass, type Page } from "./pages.ts";
import { smarten, smartText } from "./typography.ts";

export interface Context {
  sourceDir: string;
  links: LinkIndex;
  diagnostics: Diagnostics;
}

// Attributes that only matter on the website. The title of an image repeats
// its caption.
const ignoredAttributes = new Set(["id", "className", "alt"]);
const attributes: Record<string, string[]> = {
  a: ["href", "name"],
  img: ["src", "title"],
  ol: ["start", "style"],
  span: ["style"],
  td: ["align"],
  th: ["align"],
};
const classes: Record<string, string[]> = {
  a: ["footnoteRef"],
  div: ["center", "figure", "footnotes"],
  p: ["center", "figcaption"],
  pre: ["sourceCode", "alloy", "lisp"],
  span: ["amp", "caps", "citation", "dquo", "math"],
  tr: ["header", "odd", "even"],
};
/** Names of languages stand next to this class on code blocks. */
const highlighted = "sourceCode";
/** Elements that Pandoc reads as they are. */
const plain = new Set("em strong ul dl dt dd li blockquote br sup sub".split(" "));
/**
 * One chapter marks the parts of its data with background colours. They become
 * bold and italics, which also work in black and white.
 */
const backgrounds: Record<string, string | undefined> = {
  "background-color:lightblue": "strong",
  "background-color:lightgreen": "em",
  "background-color:pink": undefined,
};

const stringifier = unified().use(rehypeStringify);

export async function renderPage(page: Page, context: Context): Promise<string> {
  const { diagnostics, links, sourceDir } = context;
  const notes = new Map<string, Element>();
  const usedNotes = new Set<string>();
  const line = (node: ElementContent) => node.position?.start.line ?? 1;
  const fail = (node: ElementContent, message: string) =>
    diagnostics.error(page.file, line(node), message);

  collectNotes(page.content);
  smarten({ children: page.content });
  const body = await renderAll(page.content);
  const noteBlocks: ElementContent[] = [];
  for (const [id, note] of notes) {
    if (!usedNotes.has(id)) fail(note, `nothing refers to footnote ${id}`);
    noteBlocks.push(
      element(
        "div",
        { className: ["note"], id: anchorId(page, id) },
        await renderAll(withoutBackLink(note, id)),
      ),
    );
  }
  return stringifier.stringify({ type: "root", children: [...body, ...noteBlocks] });

  async function renderAll(nodes: ElementContent[]): Promise<ElementContent[]> {
    // Comments are the only other kind of node in parsed HTML.
    const out: ElementContent[] = [];
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      if (node.type === "text") out.push(node);
      if (node.type !== "element") continue;
      const isFigure = hasClass(node, "figure");
      if (!isFigure && node.tagName !== "table") {
        const rendered = await render(node);
        // An anchor below a heading would leave an empty line there.
        const last = out.findLast((other) => other.type === "element");
        if (last && /^h[2-4]$/.test(last.tagName) && rendered.every(isAnchorOnly)) {
          last.children.push(...rendered.flatMap(anchorsIn));
        } else out.push(...rendered);
        continue;
      }
      // The caption is the paragraph that follows.
      const next = nodes.findIndex(
        (other, at) => at > index && other.type === "element" && !isEmptyParagraph(other),
      );
      const caption = nodes[next];
      const found = caption?.type === "element" && isCaption(caption, isFigure);
      if (found) index = next;
      const content = isFigure ? await images(node) : [await table(node)];
      out.push(...(await figure(node, content, found ? caption : undefined)));
    }
    return out;
  }

  async function render(node: Element): Promise<ElementContent[]> {
    const { tagName } = node;
    check(node);
    const inside = () => renderAll(node.children);

    if (hasClass(node, "footnotes")) return [];
    if (plain.has(tagName)) {
      return [element(tagName, {}, [...anchor(node), ...(await inside())])];
    }

    switch (tagName) {
      case "h2":
      case "h3":
      case "h4":
        return [element(tagName, {}, [...anchor(node), ...(await inside())])];
      case "p": {
        if (hasClass(node, "figcaption")) fail(node, "caption without a figure");
        const children = await inside();
        if (children.every(isBlank)) return [];
        return [element("p", {}, [...anchor(node), ...children])];
      }
      case "ol":
        return [element("ol", { start: node.properties.start }, await inside())];
      case "a":
        return link(node);
      case "b":
        return [element("strong", {}, await inside())];
      case "code":
        return code(node);
      case "pre":
        // Pandoc drops one newline at each end.
        return [element("pre", {}, [text(`\n${codeText(node, fail)}\n`)])];
      case "span":
        return span(node);
      case "script":
        // The text for browsers without scripts follows in a <noscript>.
        return [];
      case "noscript":
        return inside();
    }
    fail(node, `unknown element <${tagName}>`);
    return [];
  }

  /** Every attribute and class must be known, so that nothing gets lost unnoticed. */
  function check(node: Element): void {
    if (node.tagName === "script") return;
    for (const [name, value] of Object.entries(node.properties)) {
      if (!ignoredAttributes.has(name) && !attributes[node.tagName]?.includes(name)) {
        fail(node, `unknown attribute ${name}="${String(value)}" on <${node.tagName}>`);
      }
    }
    if (hasClass(node, highlighted)) return;
    for (const name of (node.properties.className as string[] | undefined) ?? []) {
      if (!classes[node.tagName]?.includes(name)) {
        fail(node, `unknown class "${name}" on <${node.tagName}>`);
      }
    }
  }

  function anchor(node: Element): Element[] {
    const name = anchorName(node);
    const id = name && anchorId(page, name);
    return id && links.isUsed(id) ? [element("span", { className: ["anchor"], id }, [])] : [];
  }

  // Footnotes

  function collectNotes(nodes: ElementContent[]): void {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      if (hasClass(node, "footnotes")) {
        for (const item of findAll(node, "li")) {
          if (item.properties.id) notes.set(String(item.properties.id), item);
        }
      } else collectNotes(node.children);
    }
  }

  function noteMark(node: Element): Element {
    const id = String(node.properties.href).slice(1);
    if (!notes.has(id)) fail(node, `no footnote ${id}`);
    if (usedNotes.has(id)) fail(node, `second reference to footnote ${id}`);
    usedNotes.add(id);
    return element("span", { className: ["noteref"], dataNote: anchorId(page, id) }, []);
  }

  /** The note without the arrow that leads back to the text. */
  function withoutBackLink(note: Element, id: string): ElementContent[] {
    const back = `#${id.replace(/^fn/, "fnref")}`;
    const strip = (nodes: ElementContent[]): ElementContent[] =>
      nodes
        .filter((node) => node.type !== "element" || node.properties.href !== back)
        .map((node) =>
          node.type === "element" ? { ...node, children: strip(node.children) } : node,
        );
    return strip(note.children);
  }

  // Inline content

  async function link(node: Element): Promise<ElementContent[]> {
    if (hasClass(node, "footnoteRef")) return [noteMark(node)];
    const children = await renderAll(node.children);
    if (node.properties.href === undefined) return [...anchor(node), ...children];
    const target = links.resolve(page, node);
    if (!target) return children;
    const href = target.kind === "external" ? target.href : `#${target.id}`;
    return [element("a", { href }, children)];
  }

  async function code(node: Element): Promise<ElementContent[]> {
    // Pandoc keeps no markup inside code, so the code goes inside the markup.
    const out: ElementContent[] = [];
    for (const child of node.children) {
      if (child.type === "text") out.push(element("code", {}, [child]));
      else if (child.type === "element" && child.tagName === "br") out.push(child);
      else if (child.type === "element") {
        const inner = { ...child, children: [element("code", {}, child.children)] };
        out.push(...(await render(inner)));
      }
    }
    return out;
  }

  async function span(node: Element): Promise<ElementContent[]> {
    if (hasClass(node, "math")) {
      const formula = parseFormula(toString(node));
      if (formula?.display) {
        return [element("span", { className: ["display"], dataTex: formula.tex }, [])];
      }
      if (formula) return [element("span", { className: ["formula"] }, [text(formula.tex)])];
      if (/[\\$]/.test(toString(node))) fail(node, "cannot read the formula");
    }
    const children = await renderAll(node.children);
    const style = node.properties.style;
    if (style === undefined) return children;
    if (!Object.hasOwn(backgrounds, String(style))) fail(node, `unknown style "${String(style)}"`);
    const tagName = backgrounds[String(style)];
    return tagName ? [element(tagName, {}, children)] : children;
  }

  // Figures and tables

  /** Table captions are normal paragraphs that start with the number in bold. */
  function isCaption(node: Element, ofFigure: boolean): boolean {
    if (ofFigure) return hasClass(node, "figcaption");
    const bold = node.children.find((child) => child.type === "element");
    return (
      node.tagName === "p" &&
      bold?.type === "element" &&
      bold.tagName === "b" &&
      /^\W*Table \d/.test(toString(node)) &&
      /^Table \d/.test(toString(bold))
    );
  }

  /** The caption contains the number already. */
  async function figure(
    node: Element,
    content: ElementContent[],
    captionNode: Element | undefined,
  ): Promise<ElementContent[]> {
    check(node);
    const caption =
      captionNode ??
      node.children.find(
        (child): child is Element => child.type === "element" && child.tagName === "caption",
      );
    if (!caption) return content;
    check(caption);
    const inner = caption.children.flatMap((child) =>
      child.type === "element" && child.tagName === "small" ? child.children : [child],
    );
    // Some captions start with a colon that belongs to the markup of the source.
    const first = inner.find((child) => !isBlank(child));
    if (first?.type === "text") first.value = first.value.replace(/^\s*:\s*/, "");
    return [
      element("div", { className: ["figure"] }, [
        ...content,
        element("div", { className: ["caption"] }, [element("p", {}, await renderAll(inner))]),
      ]),
    ];
  }

  async function images(node: Element): Promise<ElementContent[]> {
    const out: ElementContent[] = [];
    for (const child of node.children) {
      if (isBlank(child) || child.type === "comment") continue;
      if (child.type === "element" && child.tagName === "a") out.push(...anchor(child));
      else if (child.type === "element" && child.tagName === "img") out.push(await image(child));
      else fail(child, "unexpected content in a figure");
    }
    return [element("p", {}, out)];
  }

  async function image(node: Element): Promise<Element> {
    check(node);
    const file = path.resolve(sourceDir, path.dirname(page.file), String(node.properties.src));
    let width = 0;
    try {
      width = await imageWidth(file);
    } catch (error) {
      fail(node, (error as Error).message);
    }
    const root = path.join(sourceDir, path.dirname(page.file));
    return element(
      "img",
      { src: path.join("images", path.relative(root, file)), dataPixels: String(width) },
      [],
    );
  }

  async function table(node: Element): Promise<Element> {
    const section = async (rows: Element[]): Promise<ElementContent[]> => {
      const out: ElementContent[] = [];
      for (const row of rows) {
        check(row);
        const cells: ElementContent[] = [];
        for (const cell of row.children) {
          if (cell.type !== "element") continue;
          check(cell);
          cells.push(
            element(cell.tagName, { align: cell.properties.align }, await renderAll(cell.children)),
          );
        }
        out.push(element("tr", {}, cells));
      }
      return out;
    };
    const head = findAll(node, "thead").flatMap((part) => findAll(part, "tr"));
    const body = findAll(node, "tr").filter((row) => !head.includes(row));
    return element("table", {}, [
      ...(head.length > 0 ? [element("thead", {}, await section(head))] : []),
      element("tbody", {}, await section(body)),
    ]);
  }
}

function isBlank(node: ElementContent): boolean {
  return node.type === "text" && node.value.trim() === "";
}

function isEmptyParagraph(node: Element): boolean {
  return node.tagName === "p" && node.children.every(isBlank);
}

function anchorsIn(node: ElementContent): Element[] {
  if (node.type !== "element") return [];
  return hasClass(node, "anchor") ? [node] : node.children.flatMap(anchorsIn);
}

function isAnchorOnly(node: ElementContent): boolean {
  if (node.type !== "element") return isBlank(node);
  return hasClass(node, "anchor") || (node.tagName === "p" && node.children.every(isAnchorOnly));
}

export function titleElement(page: Page): string {
  const heading = element(
    "h1",
    { id: page.id, className: [page.kind], dataAuthors: smartText(page.authors) },
    [text(smartText(page.title))],
  );
  return stringifier.stringify({ type: "root", children: [heading] });
}
