import GithubSlugger from "github-slugger";
import type { Element, ElementContent, Root as HastRoot } from "hast";
import type {
  Code,
  FootnoteDefinition,
  FootnoteReference,
  Heading,
  Html,
  Image,
  Link,
  Literal,
  Paragraph,
  Root,
  Table,
} from "mdast";
import { defaultHandlers, type Handler, type Handlers } from "mdast-util-to-hast";
import { toString } from "mdast-util-to-string";
import rehypeStringify from "rehype-stringify";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import type { Diagnostics } from "./error.ts";
import { FigureRegistry } from "./figures.ts";
import { element, raw, text } from "./html.ts";
import { SiteIndex, type PageHeading } from "./links.ts";
import type { Page } from "./pages.ts";

const KNOWN_NODES = new Set([
  "root",
  "yaml",
  "paragraph",
  "heading",
  "text",
  "emphasis",
  "strong",
  "delete",
  "inlineCode",
  "link",
  "image",
  "list",
  "listItem",
  "blockquote",
  "code",
  "thematicBreak",
  "table",
  "tableRow",
  "tableCell",
  "footnoteDefinition",
  "footnoteReference",
  "math",
  "inlineMath",
  "html",
  "break",
  "definition",
]);

const LANGUAGE_ALIASES = new Map<string, string>([
  ["c++", "cpp"],
  ["cpp", "cpp"],
  ["asm", "nasm"],
  ["nasm", "nasm"],
  ["c", "c"],
  ["bash", "bash"],
  ["python", "python"],
  ["java", "java"],
  ["yaml", "yaml"],
  ["center", "center"],
]);

export interface ParsedPage {
  page: Page;
  tree: Root;
  headings: Map<Heading, string>;
  minimumHeadingDepth: number;
  footnotes: Map<string, FootnoteDefinition>;
}

interface RenderContext {
  page: Page;
  diagnostics: Diagnostics;
  site: SiteIndex;
  figures: FigureRegistry;
  headings: Map<Heading, string>;
  minimumHeadingDepth: number;
  footnotes: Map<string, FootnoteDefinition>;
  lineOf: (node: { position?: { start: { line: number } } | undefined }) => number;
  inCaption: boolean;
}

export function parsePages(
  pages: Page[],
  site: SiteIndex,
  diagnostics: Diagnostics,
): ParsedPage[] {
  const parser = unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ["yaml"])
    .use(remarkGfm)
    .use(remarkMath);

  const parsed: ParsedPage[] = [];
  for (const page of pages) {
    const tree = parser.parse(page.prepared.text) as Root;
    validateTree(page, tree, diagnostics);
    const footnotes = validateFootnotes(page, tree, diagnostics);
    validateDollarCount(page, tree, diagnostics);

    const slugger = new GithubSlugger();
    const headings = new Map<Heading, string>();
    let minimumHeadingDepth = Infinity;
    const headingList: Heading[] = [];
    walk(tree, (node) => {
      if (node.type === "heading") {
        const heading = node as Heading;
        headingList.push(heading);
        minimumHeadingDepth = Math.min(minimumHeadingDepth, heading.depth);
      }
    });

    for (const heading of headingList) {
      const slug = slugger.slug(toString(heading).trim());
      const id = `${page.id}--${slug}`;
      headings.set(heading, id);
      site.addHeading(page, {
        line: sourceLine(page, heading),
        id,
      });
    }

    parsed.push({
      page,
      tree,
      headings,
      minimumHeadingDepth:
        minimumHeadingDepth === Infinity ? 3 : minimumHeadingDepth,
      footnotes,
    });
  }

  return parsed;
}

export async function renderPage(
  parsed: ParsedPage,
  page: Page,
  site: SiteIndex,
  figures: FigureRegistry,
  diagnostics: Diagnostics,
): Promise<string> {
  const context: RenderContext = {
    page,
    diagnostics,
    site,
    figures,
    headings: parsed.headings,
    minimumHeadingDepth: parsed.minimumHeadingDepth,
    footnotes: parsed.footnotes,
    lineOf: (node) => {
      const line = node.position?.start.line ?? 1;
      return page.prepared.lineMap[line - 1] ?? line;
    },
    inCaption: false,
  };

  const processor = createProcessor(context);
  const hast = (await processor.run(parsed.tree)) as HastRoot;
  return String(processor.stringify(hast));
}

function createProcessor(context: RenderContext) {
  const handlers: Handlers = {
    heading: headingHandler(context),
    paragraph: paragraphHandler(context),
    code: codeHandler(context),
    table: tableHandler(),
    link: linkHandler(context),
    image: imageHandler(context),
    footnoteReference: footnoteHandler(context),
    footnoteDefinition: () => undefined,
    html: htmlHandler(context),
    math: displayMathHandler(context),
    inlineMath: inlineMathHandler(context),
    yaml: () => undefined,
    definition: () => undefined,
  };

  return unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ["yaml"])
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkRehype, { handlers })
    .use(rehypeStringify, { allowDangerousHtml: true });
}

function headingHandler(context: RenderContext): Handler {
  return (state, node) => {
    const heading = node as Heading;
    const id = context.headings.get(heading);
    if (!id) {
      context.diagnostics.error(
        context.page.file,
        context.lineOf(heading),
        "Heading was not indexed",
      );
      return undefined;
    }

    const level = 3 + heading.depth - context.minimumHeadingDepth;
    if (level > 6) {
      context.diagnostics.error(
        context.page.file,
        context.lineOf(heading),
        "Heading is too deeply nested for HTML",
      );
    }

    const properties =
      context.page.kind === "chapter"
        ? { id, className: ["unnumbered"] }
        : { id };
    return element(`h${Math.min(6, level)}`, properties, state.all(heading));
  };
}

function paragraphHandler(context: RenderContext): Handler {
  return (state, node) => {
    const paragraph = node as Paragraph;
    if (!paragraph.children.some((child) => child.type === "image")) {
      return defaultHandlers.paragraph(state, paragraph);
    }

    const blocks: ElementContent[] = [];
    let inline: Paragraph["children"] = [];

    const flush = (): void => {
      if (!hasVisibleContent(inline)) {
        inline = [];
        return;
      }
      const part = { ...paragraph, children: inline } as Paragraph;
      blocks.push(element("p", {}, state.all(part)));
      inline = [];
    };

    for (const child of paragraph.children) {
      if (child.type === "image") {
        flush();
        const figure = renderFigure(context, child, context.lineOf(child));
        if (figure) {
          blocks.push(figure);
        }
      } else {
        inline.push(child);
      }
    }
    flush();

    return blocks;
  };
}

function imageHandler(context: RenderContext): Handler {
  return (_state, node) => {
    const image = node as Image;
    return renderFigure(context, image, context.lineOf(image)) ?? [];
  };
}

function renderFigure(
  context: RenderContext,
  image: Image,
  line: number,
): Element | undefined {
  if (context.inCaption) {
    context.diagnostics.error(
      context.page.file,
      line,
      "Images inside image captions are not supported",
    );
    return undefined;
  }

  const name = context.figures.register(context.page, image.url, line);
  if (!name) {
    return undefined;
  }

  const children: ElementContent[] = [
    element("img", { src: `figures/${name}` }, []),
  ];

  const alt = rawAlt(context.page, image);
  if (alt.trim() !== "") {
    const caption = renderCaption(context, alt, line);
    children.push(
      element("div", { className: ["caption"] }, [
        element("p", {}, caption),
      ]),
    );
  }

  return element("div", { className: ["figure"] }, children);
}

/**
 * The alt text as written in the source. `mdast` turns it into plain text,
 * dropping inline math, but the caption has to be rendered as markdown.
 */
function rawAlt(page: Page, image: Image): string {
  const position = image.position;
  if (!position || position.start.offset === undefined || position.end.offset === undefined) {
    return image.alt ?? "";
  }
  const source = page.prepared.text.slice(position.start.offset, position.end.offset);
  if (!source.startsWith("![")) {
    return image.alt ?? "";
  }

  let depth = 0;
  for (let index = 2; index < source.length; index += 1) {
    const character = source[index];
    if (character === "\\") {
      index += 1;
    } else if (character === "[") {
      depth += 1;
    } else if (character === "]") {
      if (depth === 0) {
        return source.slice(2, index);
      }
      depth -= 1;
    }
  }
  return image.alt ?? "";
}

function renderCaption(
  context: RenderContext,
  markdown: string,
  line: number,
): ElementContent[] {
  const captionContext: RenderContext = {
    ...context,
    lineOf: () => line,
    inCaption: true,
  };
  const processor = createProcessor(captionContext);
  const tree = processor.parse(markdown) as Root;

  if (
    tree.children.length !== 1 ||
    tree.children[0].type !== "paragraph"
  ) {
    context.diagnostics.error(
      context.page.file,
      line,
      "Image caption must be a single paragraph",
    );
    return [text(markdown)];
  }

  const hast = processor.runSync(tree) as HastRoot;
  const paragraph = hast.children[0];
  if (!paragraph || paragraph.type !== "element" || paragraph.tagName !== "p") {
    context.diagnostics.error(
      context.page.file,
      line,
      "Image caption could not be rendered",
    );
    return [text(markdown)];
  }
  return paragraph.children;
}

function codeHandler(context: RenderContext): Handler {
  return (_state, node) => {
    const code = node as Code;
    const info = (code.lang ?? "").trim();
    if (code.meta !== null && code.meta !== undefined) {
      context.diagnostics.error(
        context.page.file,
        context.lineOf(code),
        "Code fence metadata is not supported",
      );
    }

    let language: string;
    if (info === "") {
      language = "text";
    } else {
      const mapped = LANGUAGE_ALIASES.get(info.toLowerCase());
      if (!mapped) {
        context.diagnostics.error(
          context.page.file,
          context.lineOf(code),
          `Unknown code language "${info}"`,
        );
        language = "text";
      } else {
        language = mapped;
      }
    }

    return element("pre", { className: [language] }, [
      element("code", {}, [text(code.value)]),
    ]);
  };
}

function tableHandler(): Handler {
  return (state, node) => {
    const rendered = defaultHandlers.table(state, node as Table);
    if (!rendered) {
      return undefined;
    }
    return element("div", { className: ["table"] }, [rendered as Element]);
  };
}

function linkHandler(context: RenderContext): Handler {
  return (state, node) => {
    const link = node as Link;
    const resolved = context.site.resolve(
      link.url,
      context.page,
      context.lineOf(link),
    );
    if (resolved.kind === "internal") {
      return element(
        "a",
        { className: ["xref"], href: `#${resolved.id}` },
        state.all(link),
      );
    }
    if (resolved.kind === "external") {
      return element(
        "a",
        { className: ["external"], href: resolved.href },
        state.all(link),
      );
    }
    return state.all(link);
  };
}

function footnoteHandler(context: RenderContext): Handler {
  return (state, node) => {
    const reference = node as FootnoteReference;
    const definition = context.footnotes.get(reference.identifier);
    if (!definition) {
      context.diagnostics.error(
        context.page.file,
        context.lineOf(reference),
        `Footnote "${reference.identifier}" is not defined`,
      );
      return [];
    }

    const paragraph = definition.children[0];
    return element("span", { className: ["footnote"] }, state.all(paragraph));
  };
}

function displayMathHandler(context: RenderContext): Handler {
  return (_state, node) => {
    const formula = node as Literal;
    if (formula.value.includes("</script")) {
      context.diagnostics.error(
        context.page.file,
        context.lineOf(formula),
        "Formula contains a closing script tag",
      );
    }
    return raw(
      `<script type="math/tex; mode=display">${formula.value}</script>`,
    );
  };
}

function inlineMathHandler(context: RenderContext): Handler {
  return (_state, node) => {
    const formula = node as Literal;
    if (formula.value.includes("</script")) {
      context.diagnostics.error(
        context.page.file,
        context.lineOf(formula),
        "Formula contains a closing script tag",
      );
    }
    // The site runs inline formulas, unlike display ones, through Markdown first,
    // so the source escapes TeX's own backslashes: "\\%" there means "\%".
    const tex = formula.value.replace(/\\([!-/:-@[-`{-~])/g, "$1");
    return raw(`<script type="math/tex">${tex}</script>`);
  };
}

function htmlHandler(context: RenderContext): Handler {
  return (_state, node) => {
    const html = node as Html;
    const line = context.lineOf(html);
    const match =
      /^<pre class=(['"])center-pre\1>\n([\s\S]*?)\n<\/pre>$/.exec(html.value);
    if (!match) {
      context.diagnostics.error(
        context.page.file,
        line,
        "Unsupported raw HTML",
      );
      return [];
    }

    const paragraphs: ElementContent[] = [];
    for (const contentLine of match[2].split("\n")) {
      paragraphs.push(element("p", {}, rawPreLine(context, contentLine, line)));
    }
    return element("div", { className: ["rawpre"] }, paragraphs);
  };
}

function rawPreLine(
  context: RenderContext,
  line: string,
  sourceLine: number,
): ElementContent[] {
  const children: ElementContent[] = [];
  let bold = false;
  let underline = false;
  let position = 0;

  const pushText = (value: string): void => {
    if (value === "") {
      return;
    }
    let content: ElementContent = text(value.replaceAll(" ", "\u00a0"));
    if (underline) {
      content = element("span", { className: ["underline"] }, [content]);
    }
    if (bold) {
      content = element("strong", {}, [content]);
    }
    children.push(content);
  };

  while (position < line.length) {
    const character = line[position];

    if (character === "<") {
      if (line.startsWith("<b>", position)) {
        if (bold) {
          context.diagnostics.error(
            context.page.file,
            sourceLine,
            "Nested <b> in raw HTML",
          );
        }
        bold = true;
        position += 3;
        continue;
      }
      if (line.startsWith("</b>", position)) {
        if (!bold) {
          context.diagnostics.error(
            context.page.file,
            sourceLine,
            "Unmatched </b> in raw HTML",
          );
        }
        bold = false;
        position += 4;
        continue;
      }
      if (line.startsWith("<u>", position)) {
        if (underline) {
          context.diagnostics.error(
            context.page.file,
            sourceLine,
            "Nested <u> in raw HTML",
          );
        }
        underline = true;
        position += 3;
        continue;
      }
      if (line.startsWith("</u>", position)) {
        if (!underline) {
          context.diagnostics.error(
            context.page.file,
            sourceLine,
            "Unmatched </u> in raw HTML",
          );
        }
        underline = false;
        position += 4;
        continue;
      }

      const tag = /^<\/?[A-Za-z][^>]*>/.exec(line.slice(position));
      if (tag) {
        context.diagnostics.error(
          context.page.file,
          sourceLine,
          `Unsupported tag "${tag[0]}" in raw HTML`,
        );
        position += tag[0].length;
        continue;
      }
    }

    let end = position + 1;
    while (end < line.length) {
      if (line[end] !== "<") {
        end += 1;
        continue;
      }
      if (
        line.startsWith("<b>", end) ||
        line.startsWith("</b>", end) ||
        line.startsWith("<u>", end) ||
        line.startsWith("</u>", end) ||
        /^<\/?[A-Za-z][^>]*>/.test(line.slice(end))
      ) {
        break;
      }
      end += 1;
    }

    pushText(line.slice(position, end));
    position = end;
  }

  if (bold || underline) {
    context.diagnostics.error(context.page.file, sourceLine, "Unclosed tag in raw HTML");
  }
  return children;
}

function hasVisibleContent(children: Paragraph["children"]): boolean {
  return children.some((child) => {
    if (child.type === "text") {
      return child.value.trim() !== "";
    }
    return true;
  });
}

interface Positioned {
  position?: { start: { line: number } } | undefined;
}

function walk(node: unknown, visit: (node: Positioned & { type: string; children?: unknown[] }) => void): void {
  const typed = node as Positioned & { type: string; children?: unknown[] };
  visit(typed);
  for (const child of typed.children ?? []) {
    walk(child, visit);
  }
}

function sourceLine(page: Page, node: Positioned): number {
  const line = node.position?.start.line ?? 1;
  return page.prepared.lineMap[line - 1] ?? line;
}

function validateTree(
  page: Page,
  tree: Root,
  diagnostics: Diagnostics,
): void {
  walk(tree, (node) => {
    if (!KNOWN_NODES.has(node.type)) {
      diagnostics.error(
        page.file,
        sourceLine(page, node),
        `Unsupported markdown node "${node.type}"`,
      );
    }
  });
}

function validateFootnotes(
  page: Page,
  tree: Root,
  diagnostics: Diagnostics,
): Map<string, FootnoteDefinition> {
  const definitions = new Map<string, FootnoteDefinition>();
  const references = new Map<string, { count: number; line: number }>();

  walk(tree, (node) => {
    if (node.type === "footnoteDefinition") {
      const definition = node as unknown as FootnoteDefinition;
      if (definitions.has(definition.identifier)) {
        diagnostics.error(
          page.file,
          sourceLine(page, definition),
          `Duplicate footnote "${definition.identifier}"`,
        );
      }
      definitions.set(definition.identifier, definition);
    } else if (node.type === "footnoteReference") {
      const reference = node as unknown as FootnoteReference;
      const line = sourceLine(page, reference);
      const seen = references.get(reference.identifier);
      if (seen) {
        seen.count += 1;
        if (seen.count === 2) {
          diagnostics.error(
            page.file,
            line,
            `Footnote "${reference.identifier}" is referenced more than once`,
          );
        }
      } else {
        references.set(reference.identifier, { count: 1, line });
      }
    }
  });

  for (const [identifier, definition] of definitions) {
    if (!references.has(identifier)) {
      diagnostics.error(
        page.file,
        sourceLine(page, definition),
        `Footnote "${identifier}" is never referenced`,
      );
    }
    if (
      definition.children.length !== 1 ||
      definition.children[0].type !== "paragraph"
    ) {
      diagnostics.error(
        page.file,
        sourceLine(page, definition),
        `Footnote "${identifier}" must have exactly one paragraph`,
      );
    }
  }

  for (const [identifier, reference] of references) {
    if (!definitions.has(identifier)) {
      diagnostics.error(
        page.file,
        reference.line,
        `Footnote "${identifier}" is not defined`,
      );
    }
  }

  return definitions;
}

function countDisplayMath(tree: Root): number {
  let count = 0;
  walk(tree, (node) => {
    if (node.type === "math") {
      count += 1;
    }
  });
  return count;
}

function validateDollarCount(
  page: Page,
  tree: Root,
  diagnostics: Diagnostics,
): void {
  let firstLine = 1;
  walk(tree, (node) => {
    if (node.type === "math") {
      firstLine = sourceLine(page, node);
      return;
    }
  });
  const display = countDisplayMath(tree);
  const expected = page.prepared.dollarCount / 2;
  if (display !== expected) {
    diagnostics.error(
      page.file,
      firstLine,
      `Found ${display} display formulas for ${page.prepared.dollarCount} "$$" delimiters`,
    );
  }
}

export type { PageHeading };
