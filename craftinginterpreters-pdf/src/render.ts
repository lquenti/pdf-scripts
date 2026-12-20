import type { Element, ElementContent, Root, Text } from "hast";
import { raw as parseRaw } from "hast-util-raw";
import { toString as hastToString } from "hast-util-to-string";
import type { Heading } from "mdast";
import { toHast } from "mdast-util-to-hast";
import { toString } from "mdast-util-to-string";
import rehypeStringify from "rehype-stringify";
import { unified } from "unified";
import { VFile } from "vfile";
import type { Diagnostics } from "./error.ts";
import { COMMA, COMMENT, END, highlight, KEYWORD, knowsLanguage, NOTE } from "./highlight.ts";
import { element, text } from "./html.ts";
import { pngWidth } from "./images.ts";
import type { LinkIndex } from "./links.ts";
import { codeLine, fileName, type CodeTag, type Page } from "./pages.ts";
import type { LabelPart, Snippet } from "./snippets.ts";
import { smarten, smartText } from "./typography.ts";

export interface Context {
  sourceDir: string;
  links: LinkIndex;
  snippets: Map<CodeTag, Snippet>;
  diagnostics: Diagnostics;
}

// Full-width drawings on the website have this many pixels. All others are
// drawn at the same scale.
const FULL_WIDTH = 1824;

const plainElements = new Set(
  "p ul ol li em strong code br blockquote table thead tbody tr td th".split(" "),
);
const stringifier = unified().use(rehypeStringify);

/** The kinds of special second-level headings, which have no number. */
function specialAnchor(title: string, depth: number): string | undefined {
  if (title === "Challenges" && depth === 2) return "challenges";
  if (title.startsWith("Design Note:")) return "design-note";
  return undefined;
}

function headingAnchor(heading: Heading): string {
  const title = toString(heading);
  // The website adds an underscore to tell the introduction's own heading
  // apart from the challenges at the end of a chapter.
  return (
    specialAnchor(title, heading.depth) ??
    (title === "Challenges" ? "challenges_" : fileName(title))
  );
}

export function indexHeadings(page: Page, context: Context): void {
  for (const node of page.tree.children) {
    if (node.type !== "heading") continue;
    try {
      context.links.addHeading(page, headingAnchor(node));
    } catch (error) {
      context.diagnostics.error(
        page.file,
        node.position?.start.line ?? 1,
        (error as Error).message,
      );
    }
  }
}

/** Render the text of one page, without its title. */
export async function renderPage(page: Page, context: Context): Promise<string> {
  const { diagnostics, snippets, links } = context;
  const codeBlocks: Element[] = [];
  const notes = new Map<string, Element>();
  const usedNotes = new Set<string>();
  const usedTags = new Set<CodeTag>();

  const fail = (node: { position?: { start: { line: number } } }, message: string) =>
    diagnostics.error(page.file, node.position?.start.line ?? 1, message);

  /** Code must not go through the HTML parser, so it is swapped in later. */
  function placeholder(block: Element): Element {
    codeBlocks.push(block);
    return element("div", { dataCode: String(codeBlocks.length - 1) }, []);
  }

  // Markdown to HTML

  const converted = toHast(page.tree, {
    allowDangerousHtml: true,
    handlers: {
      code(_state, node) {
        const language: string = node.lang ?? "";
        if (!knowsLanguage(language)) {
          fail(node, language ? `unknown language "${language}"` : "code block without a language");
          return undefined;
        }
        const lines = String(node.value).split("\n");
        const block = codeElement(undefined, [["new", lines.map((l) => code(l, language))]]);
        return placeholder(block);
      },
      paragraph(state, node) {
        const line = codeLine(node);
        if (line) {
          const tag = page.tags.get(line.name);
          const snippet = tag && snippets.get(tag);
          if (!tag || !snippet) {
            fail(node, `no code found for snippet "${line.name}"`);
            return undefined;
          }
          usedTags.add(tag);
          return placeholder(snippetElement(tag, snippet));
        }
        if (/^\s*\^code/m.test(toString(node))) fail(node, "malformed ^code line");
        const result = element("p", {}, state.all(node));
        state.patch(node, result);
        return result;
      },
      heading(state, node) {
        const anchor = headingAnchor(node);
        if (node.depth !== 2 && node.depth !== 3) {
          fail(node, `unexpected heading level ${node.depth}`);
        }
        const special = specialAnchor(toString(node), node.depth);
        const result = element(
          `h${node.depth}`,
          { id: `${page.id}--${anchor}`, className: special ? [special] : [] },
          state.all(node),
        );
        state.patch(node, result);
        return result;
      },
    },
  }) as Root;
  // With the file, the parser keeps the line numbers.
  const tree = parseRaw(converted, { file: new VFile(page.markdown) }) as Root;

  for (const tag of page.tags.values()) {
    if (snippets.has(tag) && !usedTags.has(tag)) {
      diagnostics.error(page.file, 1, `snippet "${tag.name}" was not rendered`);
    }
  }

  collectMarks(tree.children as ElementContent[]);
  smarten(tree as { children: ElementContent[] });
  const children = await renderChildren(
    { children: tree.children as ElementContent[] },
    false,
  );

  const body = [...children, ...notes.values()];
  markMissingNotes(body);
  return stringifier.stringify({ type: "root", children: body });

  // HTML elements

  async function renderChildren(
    parent: { children: ElementContent[] },
    inNote: boolean,
  ): Promise<ElementContent[]> {
    const out: ElementContent[] = [];
    for (const child of parent.children) {
      if (child.type === "text") out.push(child);
      else if (child.type === "element") out.push(...(await renderElement(child, inNote)));
      else if (child.type !== "comment") fail(child, `unexpected ${child.type}`);
    }
    return attachMarks(out);
  }

  async function renderElement(node: Element, inNote: boolean): Promise<ElementContent[]> {
    const { tagName, properties } = node;
    const classes = (properties.className as string[] | undefined) ?? [];
    const [className] = classes;
    const children = () => renderChildren(node, inNote);
    const known = (...names: string[]) => {
      for (const name of Object.keys(properties)) {
        if (!names.includes(name)) fail(node, `unexpected attribute ${name} on <${tagName}>`);
      }
    };

    if (tagName === "div" && properties.dataCode !== undefined) {
      return [codeBlocks[Number(properties.dataCode)]];
    }
    if (tagName === "p" && node.children.some(hasImage)) return renderImages(node, inNote);
    if (plainElements.has(tagName)) {
      if (tagName === "ol") known("start");
      else known();
      const result = { ...node, children: await children() };
      return tagName === "em" || tagName === "strong" ? liftMarks(result) : [result];
    }

    switch (tagName) {
      case "h2":
      case "h3":
        return [{ ...node, children: await children() }];
      case "img":
        // Outside a paragraph, so this is a drawing on its own.
        return [await figure(node)];
      case "a": {
        known("href");
        const href = links.resolve(page, String(properties.href));
        if (!href) fail(node, `broken link ${String(properties.href)}`);
        return liftMarks(element("a", { href }, await children()));
      }
      case "cite":
        known();
        return [element("span", { className: ["cite"] }, await children())];
      case "aside": {
        known("name", "className");
        const name = String(properties.name);
        if (inNote) fail(node, "aside inside an aside");
        if (notes.has(name)) fail(node, `second aside "${name}"`);
        const note = element(
          "div",
          { className: ["aside"], id: noteId(name) },
          await renderChildren(node, true),
        );
        note.position = node.position;
        notes.set(name, note);
        if (usedNotes.has(name)) return [];
        // The website shows it next to the text, so mark the text before it.
        diagnostics.warn(
          page.file,
          node.position?.start.line ?? 1,
          `nothing refers to the aside "${name}"; it is attached to the text before it`,
        );
        return [element("p", {}, [mark(name, node)])];
      }
      case "span":
        if (typeof properties.name === "string" && classes.length === 0) {
          known("name");
          if (inNote) fail(node, "reference to an aside inside an aside");
          return [...(await children()), mark(properties.name, node)];
        }
        known("className");
        if (className === "small-caps") {
          return [element("span", { className: ["smallcaps"] }, await children())];
        }
        if (className === "ellipse") return [text("…")];
        break;
      case "div":
        known("className");
        if (className === "challenges" || className === "design-note") return children();
        if (className === "dedication") {
          return [element("div", { className: ["dedication"] }, await children())];
        }
        if (className === "codehilite") return [bakedSnippet(node)];
        // The same label again, for small screens.
        if (className === "source-file-narrow") return [];
        break;
    }
    fail(node, `unknown element <${tagName}${className ? ` class="${className}"` : ""}>`);
    return [];
  }

  // Asides

  function collectMarks(nodes: ElementContent[]): void {
    for (const node of nodes) {
      if (node.type !== "element") continue;
      if (node.tagName === "span" && typeof node.properties.name === "string") {
        usedNotes.add(node.properties.name);
      }
      collectMarks(node.children);
    }
  }

  function noteId(name: string): string {
    return `note--${page.id}--${name}`;
  }

  function mark(name: string, node: Element): Element {
    const result = element("span", { className: ["noteref"], dataNote: noteId(name) }, []);
    result.position = node.position;
    return result;
  }

  /** Split an inline element around note marks: LaTeX allows no paragraphs inside it. */
  function liftMarks(node: Element): Element[] {
    const out: Element[] = [];
    let part: ElementContent[] = [];
    const close = () => {
      if (part.length > 0) out.push({ ...node, children: part });
      part = [];
    };
    for (const child of node.children) {
      if (isMark(child)) {
        close();
        out.push(child);
      } else part.push(child);
    }
    close();
    return out;
  }

  /** Move note marks behind the word and punctuation they are in, and out of otherwise empty paragraphs. */
  function attachMarks(nodes: ElementContent[]): ElementContent[] {
    const out: ElementContent[] = [];
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const next = nodes[index + 1];
      // A mark in front of a word in bold or the like belongs behind it.
      if (
        isMark(node) &&
        next?.type === "element" &&
        ["em", "strong", "code", "a"].includes(next.tagName) &&
        (out.length === 0 || /\s$/.test(hastToString(out[out.length - 1])))
      ) {
        out.push(next);
        nodes[index + 1] = node;
        continue;
      }
      if (isMark(node) && next?.type === "text") {
        const rest = /^[\p{L}’]*[.,;:!?”’)…]*/u.exec(next.value)?.[0] ?? "";
        if (rest) {
          out.push(text(rest));
          nodes[index + 1] = text(next.value.slice(rest.length));
        }
      }
      if (
        node.type === "element" &&
        node.tagName === "p" &&
        node.children.length > 0 &&
        node.children.every((child) => isMark(child) || isBlank(child))
      ) {
        const marks = node.children.filter(isMark);
        const target = lastParagraph(out);
        const lines = lastCode(out);
        if (target) target.children.push(...marks);
        else if (lines) {
          const added = marks.map((item) => `${NOTE}${String(item.properties.dataNote)}${END}`);
          lines.value = `${lines.value.slice(0, -1)}${added.join("")}\n`;
        } else fail(node, "no paragraph for the mark of an aside");
        continue;
      }
      out.push(node);
    }
    return out;
  }

  function lastParagraph(nodes: ElementContent[]): Element | undefined {
    const last = nodes.findLast((node) => !isBlank(node));
    if (last?.type !== "element") return undefined;
    if (last.tagName === "p") return last;
    if (["ul", "ol", "li", "blockquote"].includes(last.tagName)) {
      return lastParagraph(last.children);
    }
    return undefined;
  }

  /** The text of a code block at the end of the nodes. */
  function lastCode(nodes: ElementContent[]): Text | undefined {
    const last = nodes.findLast((node) => !isBlank(node));
    if (last?.type !== "element" || !codeBlocks.includes(last)) return undefined;
    const pre = last.children.findLast(
      (child) =>
        child.type === "element" && (child.properties.className as string[])?.[0] === "new",
    );
    const value = pre?.type === "element" ? pre.children[0] : undefined;
    return value?.type === "text" ? value : undefined;
  }

  /** The source has marks without an aside, which do nothing on the website. */
  function markMissingNotes(nodes: ElementContent[]): void {
    const ids = new Set([...notes.keys()].map(noteId));
    const exists = (id: string, line: number) => {
      if (ids.has(id)) return true;
      diagnostics.warn(page.file, line, `no aside for mark ${id}`);
      return false;
    };
    for (const node of nodes) {
      if (node.type === "text") {
        node.value = node.value.replaceAll(
          new RegExp(`${NOTE}([^${END}]*)${END}`, "g"),
          (mark, id: string) => (exists(id, 1) ? mark : ""),
        );
      }
      if (node.type !== "element") continue;
      node.children = node.children.filter(
        (child) =>
          !isMark(child) ||
          exists(String(child.properties.dataNote), child.position?.start.line ?? 1),
      );
      markMissingNotes(node.children);
    }
  }

  // Images

  async function renderImages(node: Element, inNote: boolean): Promise<ElementContent[]> {
    const others = node.children.filter(
      (child) => !isImage(child) && !isBlank(child) && !isEmptySpan(child),
    );
    if (others.length === 0) {
      const out: ElementContent[] = [];
      for (const child of node.children) {
        if (isImage(child)) out.push(await figure(child));
        else if (isEmptySpan(child)) {
          out.unshift(element("p", {}, await renderElement(child, inNote)));
        }
      }
      return out;
    }
    const children: ElementContent[] = [];
    for (const child of node.children) {
      children.push(...(await renderInline(child)));
    }
    return [{ ...node, children: attachMarks(children) }];

    async function renderInline(child: ElementContent): Promise<ElementContent[]> {
      if (child.type !== "element") return [child];
      if (isImage(child)) return [await image(child, true)];
      if (hasImage(child)) {
        const inner: ElementContent[] = [];
        for (const grandchild of child.children) inner.push(...(await renderInline(grandchild)));
        return liftMarks({ ...child, children: inner });
      }
      return renderElement(child, inNote);
    }
  }

  async function figure(node: Element): Promise<Element> {
    return element("div", { className: ["figure"] }, [await image(node, false)]);
  }

  async function image(node: Element, inline: boolean): Promise<Element> {
    const src = String(node.properties.src);
    const [className] = (node.properties.className as string[] | undefined) ?? [];
    const symbol = className === "dot" || className === "arrow";
    if (inline !== symbol) fail(node, `unexpected place for image ${src}`);
    let width = 0;
    try {
      width = await pngWidth(context.sourceDir, src);
    } catch (error) {
      fail(node, (error as Error).message);
    }
    return element(
      "img",
      { src, dataWidth: inline ? "symbol" : Math.min(1, width / FULL_WIDTH).toFixed(4) },
      [],
    );
  }

  // Code

  /** A line of code with its highlighting. `// [name]` at its end is a note mark. */
  function code(line: string, language: string): string {
    const { rest, name } = splitMark(line);
    const styled = highlight(rest, language);
    if (!name) return styled;
    usedNotes.add(name);
    return `${styled}${NOTE}${noteId(name)}${END}`;
  }

  function snippetElement(tag: CodeTag, snippet: Snippet): Element {
    const grey = (lines: string[]) => lines.map((line) => splitMark(line).rest);
    const before = grey(snippet.before);
    if (snippet.commaLine) {
      const { rest } = splitMark(snippet.commaLine);
      const comma = rest.lastIndexOf(",");
      before.push(`${rest.slice(0, comma)}${COMMA},${END}${rest.slice(comma + 1)}`);
    }
    return codeElement(tag.showLocation ? snippet.label : undefined, [
      ["context", before],
      ["new", snippet.added.map((line) => code(line, snippet.language))],
      ["context", grey(snippet.after)],
    ]);
  }

  /** The introduction contains one example snippet as finished HTML. */
  function bakedSnippet(node: Element): Element {
    let label: LabelPart[][] | undefined;
    const parts: [string, string[]][] = [];
    for (const child of node.children) {
      if (isBlank(child)) continue;
      const [className] =
        (child.type === "element" && (child.properties.className as string[])) || [];
      if (child.type === "element" && className === "source-file") {
        label = [[]];
        for (const part of child.children) {
          if (part.type === "element" && part.tagName === "br") label.push([]);
          else {
            const value = hastToString(part).trim();
            const emphasis = part.type === "element" && part.tagName === "em";
            const spaced = part.type === "text" && /\S\s$/.test(part.value) ? `${value} ` : value;
            if (value) label[label.length - 1].push(emphasis ? { em: value } : spaced);
          }
        }
      } else if (child.type === "element" && child.tagName === "pre") {
        const value = child.children.map(bakedCode).join("").replace(/\n$/, "");
        parts.push([className === "insert" ? "new" : "context", value.split("\n")]);
      } else {
        fail(child, "unknown part of an example snippet");
      }
    }
    return codeElement(label, parts);
  }

  function bakedCode(node: ElementContent): string {
    const value = hastToString(node);
    const [className] =
      (node.type === "element" && (node.properties.className as string[])) || [];
    if (className === "k") return KEYWORD + value + END;
    if (className === "c") return COMMENT + value + END;
    return value;
  }
}

function splitMark(line: string): { rest: string; name?: string } {
  const at = line.lastIndexOf("//");
  if (at < 0) return { rest: line };
  const match = /^\/\/ (?:(.+) )?\[([-a-z0-9]+)\]$/.exec(line.slice(at));
  if (!match) return { rest: line };
  const before = line.slice(0, at);
  return { rest: match[1] ? `${before}// ${match[1]}` : before.replace(/(\S) +$/, "$1"), name: match[2] };
}

function codeElement(label: LabelPart[][] | undefined, parts: [string, string[]][]): Element {
  const children: ElementContent[] = [];
  if (label) {
    const inline: ElementContent[] = [];
    label.forEach((item, index) => {
      if (index > 0) inline.push(text(", "));
      for (const part of item) {
        inline.push(typeof part === "string" ? text(part) : element("em", {}, [text(part.em)]));
      }
    });
    children.push(element("p", {}, inline));
  }
  for (const [kind, lines] of parts) {
    if (lines.length === 0) continue;
    // Pandoc drops one newline at each end.
    children.push(element("pre", { className: [kind] }, [text(`\n${lines.join("\n")}\n`)]));
  }
  return element("div", { className: ["code"] }, children);
}

function isImage(node: ElementContent): node is Element & { tagName: "img" } {
  return node.type === "element" && node.tagName === "img";
}

function hasImage(node: ElementContent): boolean {
  return isImage(node) || (node.type === "element" && node.children.some(hasImage));
}

function isBlank(node: ElementContent): boolean {
  return node.type === "text" && node.value.trim() === "";
}

function isEmptySpan(node: ElementContent): node is Element {
  return node.type === "element" && node.tagName === "span" && node.children.length === 0;
}

function isMark(node: ElementContent): node is Element {
  return (
    node.type === "element" &&
    Array.isArray(node.properties.className) &&
    node.properties.className[0] === "noteref"
  );
}

export function titleElement(page: Page): Element {
  const className = page.numbered || page.kind !== "part" ? [page.kind] : ["part", "unnumbered"];
  return element("h1", { id: page.id, className }, [text(smartText(page.title))]);
}

export function stringify(node: ElementContent): string {
  return stringifier.stringify({ type: "root", children: [node] });
}
