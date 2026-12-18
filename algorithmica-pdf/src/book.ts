import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Diagnostics } from "./error.ts";
import { FigureRegistry } from "./figures.ts";
import { escapeHtml } from "./html.ts";
import { SiteIndex } from "./links.ts";
import { discoverBook, type BookPlan, type Page } from "./pages.ts";
import { parsePages, renderPage, type ParsedPage } from "./render.ts";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function main(): Promise<void> {
  const source = parseArguments(process.argv.slice(2));
  const diagnostics = new Diagnostics();
  const outputDir = path.join(packageDir, "dist");
  const htmlFile = path.join(outputDir, "book.html");
  const figuresFile = path.join(outputDir, "figures.json");

  await rm(htmlFile, { force: true });
  await rm(figuresFile, { force: true });

  const plan = await discoverBook(source, diagnostics);
  const pages = allPages(plan);

  const site = new SiteIndex(diagnostics);
  for (const page of pages) {
    site.addPage(page);
  }

  const parsed = parsePages(pages, site, diagnostics);
  const figures = new FigureRegistry(
    path.join(source, "content", "english", "hpc"),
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

  if (diagnostics.hasErrors) {
    diagnostics.report();
    process.exitCode = 1;
    return;
  }

  await mkdir(outputDir, { recursive: true });
  await writeFile(htmlFile, html, "utf8");
  await writeFile(
    figuresFile,
    `${JSON.stringify(figures.entries, null, 2)}\n`,
    "utf8",
  );

  diagnostics.report();
  const sectionCount = plan.chapters.reduce(
    (sum, chapter) => sum + chapter.sections.length,
    0,
  );
  console.log(
    `Wrote ${htmlFile} (${plan.chapters.length} chapters, ${sectionCount} sections, ${figures.entries.length} figures)`,
  );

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

function parseArguments(args: string[]): string {
  let source = path.resolve(packageDir, "../algorithmica");

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--source") {
      const value = args[index + 1];
      if (!value) {
        usage("--source needs a path");
      }
      source = path.resolve(value);
      index += 1;
    } else if (argument.startsWith("--source=")) {
      const value = argument.slice("--source=".length);
      if (!value) {
        usage("--source needs a path");
      }
      source = path.resolve(value);
    } else {
      usage(`Unknown argument "${argument}"`);
    }
  }

  return source;
}

function usage(message: string): never {
  console.error(message);
  console.error("Usage: npm run html -- [--source <path>]");
  process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
