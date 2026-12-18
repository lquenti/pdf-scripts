import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Diagnostics } from "./error.ts";
import { FigureRegistry } from "./figures.ts";
import { escapeHtml } from "./html.ts";
import { SiteIndex } from "./links.ts";
import { discoverBook, type BookPlan, type Page } from "./pages.ts";
import { parsePages, renderPage, type ParsedPage } from "./render.ts";

export const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const defaultSource = path.resolve(packageDir, "../algorithmica");

/** Counts from a written book, for the caller's progress message. */
export interface Book {
  chapters: number;
  sections: number;
  figures: number;
}

/**
 * Parse the shared `--source <path>` option. `command` is the npm script that
 * was invoked, so the usage message names the right one.
 */
export function parseSourceArgument(args: string[], command: string): string {
  let source = defaultSource;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--source") {
      const value = args[index + 1];
      if (!value) {
        usage("--source needs a path", command);
      }
      source = path.resolve(value);
      index += 1;
    } else if (argument.startsWith("--source=")) {
      const value = argument.slice("--source=".length);
      if (!value) {
        usage("--source needs a path", command);
      }
      source = path.resolve(value);
    } else {
      usage(`Unknown argument "${argument}"`, command);
    }
  }

  return source;
}

/**
 * Build the book and write `book.html` and `figures.json` into `outputDir`.
 * Returns undefined when the source has problems; they have already been
 * printed to stderr in that case.
 */
export async function writeBookHtml(
  sourceDir: string,
  outputDir: string,
): Promise<Book | undefined> {
  const htmlFile = path.join(outputDir, "book.html");
  const figuresFile = path.join(outputDir, "figures.json");

  await rm(htmlFile, { force: true });
  await rm(figuresFile, { force: true });

  const diagnostics = new Diagnostics();
  const plan = await discoverBook(sourceDir, diagnostics);
  const pages = allPages(plan);

  const site = new SiteIndex(diagnostics);
  for (const page of pages) {
    site.addPage(page);
  }

  const parsed = parsePages(pages, site, diagnostics);
  const figures = new FigureRegistry(
    path.join(sourceDir, "content", "english", "hpc"),
    diagnostics,
  );
  const rendered = new Map<Page, ParsedPage>();
  for (const item of parsed) {
    rendered.set(item.page, item);
  }

  const body: string[] = [];
  for (const chapter of plan.chapters) {
    body.push(titleElement("h1", chapter));
    body.push(await renderOne(chapter));
    for (const section of chapter.sections) {
      body.push(titleElement("h2", section));
      body.push(await renderOne(section));
    }
  }

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(plan.title)}</title></head><body>
${body.join("\n")}
</body></html>
`;

  diagnostics.report();
  if (diagnostics.hasErrors) {
    return undefined;
  }

  await mkdir(outputDir, { recursive: true });
  await writeFile(htmlFile, html, "utf8");
  await writeFile(
    figuresFile,
    `${JSON.stringify(figures.entries, null, 2)}\n`,
    "utf8",
  );

  const sections = plan.chapters.reduce(
    (sum, chapter) => sum + chapter.sections.length,
    0,
  );
  return {
    chapters: plan.chapters.length,
    sections,
    figures: figures.entries.length,
  };

  async function renderOne(page: Page): Promise<string> {
    const item = rendered.get(page);
    if (!item) {
      return "";
    }
    return await renderPage(item, page, site, figures, diagnostics);
  }

  function titleElement(tag: "h1" | "h2", page: Page): string {
    return `<${tag} id="${escapeHtml(page.id)}">${escapeHtml(page.title)}</${tag}>`;
  }
}

function allPages(plan: BookPlan): Page[] {
  const pages: Page[] = [];
  for (const chapter of plan.chapters) {
    pages.push(chapter);
    pages.push(...chapter.sections);
  }
  return pages;
}

function usage(message: string, command: string): never {
  console.error(message);
  console.error(`Usage: ${command} -- [--source <path>]`);
  process.exit(1);
}
