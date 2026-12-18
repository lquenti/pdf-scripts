import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import GithubSlugger from "github-slugger";
import { slug as slugify } from "github-slugger";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeStringify from "rehype-stringify";
import { defaultHandlers } from "mdast-util-to-hast";
import type { Handlers, Handler } from "mdast-util-to-hast";
import { toString } from "mdast-util-to-string";
import type { Code, Heading, Link, List, Root, Table } from "mdast";
import type { Element, Root as HastRoot, RootContent } from "hast";
import { parse as parseYaml } from "yaml";
import {
  createComponentHandlers,
  element,
  lineOf,
  text,
  type CoverTexts,
  type InternalLinkUse,
  type RenderContext,
} from "./components.ts";
import { fail } from "./error.ts";
import { loadKeyAnatomy } from "./key-anatomy.ts";
import { rewriteLink } from "./links.ts";

interface NavItem {
  title: string;
  href: string;
}

interface NavSection {
  title: string;
  description: string;
  items: NavItem[];
}

interface IdOrigin {
  file: string;
  line: number;
}

interface Frontmatter {
  title?: string;
  description?: string;
}

export interface Chapter {
  id: string;
  title: string;
  description: string;
  body: string;
}

export interface BookSection {
  id: string;
  title: string;
  partDescription?: string;
  chapters: Chapter[];
}

export interface Book {
  sections: BookSection[];
  html: string;
  problems: string[];
}

export async function buildBook(guideDir: string): Promise<Book> {
  const navigationFile = path.join(guideDir, "src/data/navigation.ts");
  await ensureReadable(navigationFile);
  const navigation = await loadNavigation(navigationFile);

  const keyAnatomy = await loadKeyAnatomy(guideDir);
  const ids = new Map<string, IdOrigin>();
  const links: InternalLinkUse[] = [];
  const problems: string[] = [];

  const addId = (id: string, file: string, line: number): void => {
    const existing = ids.get(id);
    if (existing) {
      problems.push(
        `${file}:${line}: duplicate id "${id}" (first defined at ${existing.file}:${existing.line})`,
      );
      return;
    }
    ids.set(id, { file, line });
  };

  const sections: BookSection[] = [];
  let cover: CoverTexts | undefined;
  let coverFile: string | undefined;

  for (const navSection of navigation) {
    const sectionId = `sec-${slugify(navSection.title)}`;
    addId(sectionId, navigationFile, 0);

    const chapters: Chapter[] = [];
    for (const item of navSection.items) {
      const file = chapterFile(guideDir, item.href, navigationFile);
      const articleId = articleIdForHref(item.href, navigationFile);
      addId(articleId, file, 1);

      const compiled = await renderArticle(
        file,
        articleId,
        links,
        addId,
        keyAnatomy,
      );
      if (item.href === "/") {
        cover = compiled.cover;
        coverFile = file;
      }
      chapters.push({
        id: articleId,
        title: item.title,
        description: compiled.frontmatter.description ?? "",
        body: compiled.html,
      });
    }

    sections.push({
      id: sectionId,
      title: navSection.title,
      partDescription: navSection.description,
      chapters,
    });
  }

  // The about page is not in the navigation, so it becomes its own final part.
  const aboutFile = path.join(guideDir, "pages/docs/about.mdx");
  addId("about", aboutFile, 1);
  const about = await renderArticle(
    aboutFile,
    "about",
    links,
    addId,
    keyAnatomy,
  );
  const aboutDescription = about.frontmatter.description ?? "";
  sections.push({
    id: "sec-about",
    title: "About",
    chapters: [
      {
        id: "about",
        title: about.frontmatter.title ?? "About",
        description: aboutDescription,
        body: about.html,
      },
    ],
  });
  addId("sec-about", navigationFile, 0);

  if (!cover?.title) {
    fail(coverFile ?? navigationFile, 1, "Missing the homepage hero title");
  }
  if (!cover.subtitle) {
    fail(coverFile ?? navigationFile, 1, "Missing the homepage hero subtitle");
  }

  for (const link of links) {
    if (!ids.has(link.target)) {
      problems.push(
        `${link.file}:${link.line}: link target "#${link.target}" does not exist`,
      );
    }
  }

  return { sections, html: renderBook(sections, cover), problems };
}

async function loadNavigation(navigationFile: string): Promise<NavSection[]> {
  const module = (await import(pathToFileURL(navigationFile).href)) as {
    navigation?: NavSection[];
  };
  if (!Array.isArray(module.navigation)) {
    fail(navigationFile, 1, "navigation.ts does not export a navigation array");
  }
  return module.navigation;
}

async function ensureReadable(file: string): Promise<void> {
  try {
    await access(file);
  } catch {
    fail(file, 1, "File not found");
  }
}

function chapterFile(guideDir: string, href: string, navigationFile: string): string {
  if (href === "/") {
    return path.join(guideDir, "pages/docs/introduction/what-are-api-keys.mdx");
  }
  if (href.startsWith("/docs/")) {
    return path.join(guideDir, "pages/docs", `${href.slice("/docs/".length)}.mdx`);
  }
  fail(navigationFile, 0, `Unsupported navigation href "${href}"`);
}

function articleIdForHref(href: string, navigationFile: string): string {
  if (href === "/") {
    return "introduction-what-are-api-keys";
  }
  if (href.startsWith("/docs/")) {
    const parts = href.slice("/docs/".length).split("/").filter(Boolean);
    if (parts.length === 2) {
      return parts.join("-");
    }
  }
  fail(navigationFile, 0, `Unsupported navigation href "${href}"`);
}

async function renderArticle(
  file: string,
  articleId: string,
  links: InternalLinkUse[],
  addId: (id: string, file: string, line: number) => void,
  keyAnatomy: Awaited<ReturnType<typeof loadKeyAnatomy>>,
): Promise<{
  html: string;
  frontmatter: Frontmatter;
  cover: CoverTexts;
}> {
  const source = await readFile(file, "utf8").catch(() => {
    fail(file, 1, "File not found");
  });

  const slugger = new GithubSlugger();
  const cover: CoverTexts = {};
  const context: RenderContext = {
    file,
    articleId,
    links,
    slugger,
    addId,
    keyAnatomy,
    cover,
  };
  const processor = createProcessor(context);
  const tree = processor.parse(source) as Root;
  const frontmatter = readFrontmatter(tree, file);

  const hast = (await processor.run(tree)) as HastRoot;
  cleanHast(hast);
  const html = String(processor.stringify(hast));

  return { html, frontmatter, cover };
}

function createProcessor(context: RenderContext) {
  const handlers: Handlers = {
    ...createComponentHandlers(context),
    heading: headingHandler(context),
    code: codeHandler(),
    table: tableHandler(),
    list: listHandler(context),
    link: linkHandler(context),
  };

  return unified()
    .use(remarkParse)
    .use(remarkMdx)
    .use(remarkFrontmatter, ["yaml"])
    .use(remarkGfm)
    .use(remarkRehype, { handlers })
    .use(rehypeStringify);
}

function headingHandler(context: RenderContext): Handler {
  return (state, node) => {
    const heading = node as Heading;
    const id = `${context.articleId}--${context.slugger.slug(toString(heading))}`;
    context.addId(id, context.file, lineOf(heading));
    return element(`h${Math.min(6, heading.depth + 1)}`, { id }, state.all(heading));
  };
}

function codeHandler(): Handler {
  return (_state, node) => {
    const code = node as Code;
    const properties = code.lang ? { className: [code.lang] } : {};
    return element("pre", properties, [
      element("code", {}, [text(code.value)]),
    ]);
  };
}

// Pandoc loses the list structure when items contain checkboxes, so task lists
// become plain lists in a marked block.
function listHandler(context: RenderContext): Handler {
  return (state, node) => {
    const list = node as List;
    if (!list.children.some((item) => typeof item.checked === "boolean")) {
      return defaultHandlers.list(state, list);
    }
    for (const item of list.children) {
      if (item.checked) {
        fail(context.file, lineOf(item), "Ticked checklist items are not supported");
      }
      item.checked = null;
    }
    return element("div", { className: ["checklist"] }, [defaultHandlers.list(state, list)]);
  };
}

function tableHandler(): Handler {
  return (state, node) => {
    const rendered = defaultHandlers.table(state, node as Table) as
      | Element
      | Element[]
      | undefined;
    if (!rendered) {
      return undefined;
    }
    const children = Array.isArray(rendered) ? rendered : [rendered];
    return element("div", { className: ["table"] }, children);
  };
}

function linkHandler(context: RenderContext): Handler {
  return (state, node) => {
    const link = node as Link;
    const line = lineOf(link);
    const rewritten = rewriteLink(link.url, {
      articleId: context.articleId,
      file: context.file,
      line,
    });
    if (rewritten.internal && rewritten.target) {
      context.links.push({
        target: rewritten.target,
        file: context.file,
        line,
      });
    }

    const rendered = defaultHandlers.link(state, node);
    if (rendered && !Array.isArray(rendered) && rendered.type === "element") {
      rendered.properties = {
        ...rendered.properties,
        href: rewritten.href,
        className: [rewritten.className],
      };
    }
    return rendered;
  };
}

function readFrontmatter(tree: Root, file: string): Frontmatter {
  const node = tree.children.find((child) => child.type === "yaml");
  if (!node) {
    fail(file, 1, "Missing YAML frontmatter");
  }

  let value: unknown;
  try {
    value = parseYaml(node.value);
  } catch (error) {
    fail(
      file,
      lineOf(node),
      `Invalid frontmatter: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(file, lineOf(node), "Frontmatter must be a YAML mapping");
  }

  const record = value as Record<string, unknown>;
  return {
    title: typeof record.title === "string" ? record.title : undefined,
    description:
      typeof record.description === "string" ? record.description : undefined,
  };
}

function cleanHast(root: HastRoot): void {
  root.children = root.children.filter((child) => {
    if (child.type === "text" && child.value.trim() === "") {
      return false;
    }
    return !isEmptyParagraph(child);
  });

  for (const child of root.children) {
    cleanElement(child);
  }
}

function cleanElement(node: RootContent): void {
  if (node.type !== "element") {
    return;
  }

  node.children = node.children.filter((child) => !isEmptyParagraph(child));
  for (const child of node.children) {
    cleanElement(child);
  }
}

function isEmptyParagraph(node: RootContent): boolean {
  if (node.type !== "element" || node.tagName !== "p") {
    return false;
  }
  return node.children.every(
    (child) => child.type === "text" && child.value.trim() === "",
  );
}

function renderBook(sections: BookSection[], cover: CoverTexts): string {
  const parts = sections
    .map((section) => {
      const description = section.partDescription
        ? `<div class="part-description"><p>${escapeHtml(section.partDescription)}</p></div>\n`
        : "";
      const chapters = section.chapters
        .map(
          (chapter) => `<h2 id="${chapter.id}">${escapeHtml(chapter.title)}</h2>
<div class="chapter-description"><p>${escapeHtml(chapter.description)}</p></div>
${chapter.body}`,
        )
        .join("\n");
      return `<h1 id="${section.id}">${escapeHtml(section.title)}</h1>
${description}${chapters}`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(cover.title ?? "")}</title><meta name="subtitle" content="${escapeHtml(cover.subtitle ?? "")}"></head>
<body>
${parts}
</body>
</html>
`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
