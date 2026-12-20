import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Diagnostics } from "./error.ts";
import { escapeHtml } from "./html.ts";
import { LinkIndex } from "./links.ts";
import { readPages } from "./pages.ts";
import {
  indexHeadings,
  renderPage,
  stringify,
  titleElement,
  type Context,
} from "./render.ts";
import { readSnippets } from "./snippets.ts";

export const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const defaultSource = path.resolve(packageDir, "craftinginterpreters");

/** Counts from a written book, for the caller's progress message. */
export interface Book {
  pages: number;
  snippets: number;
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
 * Build the book and write `book.html` into `outputDir`. Returns undefined
 * when the source has problems; they have already been printed to stderr in
 * that case.
 */
export async function writeBookHtml(
  sourceDir: string,
  outputDir: string,
): Promise<Book | undefined> {
  const htmlFile = path.join(outputDir, "book.html");
  await rm(htmlFile, { force: true });

  const diagnostics = new Diagnostics();
  const { title, pages } = await readPages(sourceDir, diagnostics);
  const context: Context = {
    sourceDir,
    links: new LinkIndex(),
    snippets: await readSnippets(sourceDir, pages, diagnostics),
    diagnostics,
  };
  for (const page of pages) {
    context.links.addPage(page);
    indexHeadings(page, context);
  }

  const body: string[] = [];
  let inFront = true;
  for (const page of pages) {
    if (inFront && page.kind !== "front") {
      body.push('<div class="contents"></div>');
      inFront = false;
    }
    body.push(stringify(titleElement(page)));
    body.push(await renderPage(page, context));
  }

  diagnostics.report();
  if (diagnostics.hasErrors) {
    return undefined;
  }

  await mkdir(outputDir, { recursive: true });
  await writeFile(
    htmlFile,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>
${body.join("\n")}
</body></html>
`,
    "utf8",
  );
  return { pages: pages.length, snippets: context.snippets.size };
}

function usage(message: string, command: string): never {
  console.error(message);
  console.error(`Usage: ${command} -- [--source <path>]`);
  process.exit(1);
}
