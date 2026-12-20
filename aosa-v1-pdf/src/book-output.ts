import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Diagnostics } from "./error.ts";
import { escapeHtml } from "./html.ts";
import { LinkIndex } from "./links.ts";
import { readPages } from "./pages.ts";
import { renderPage, titleElement } from "./render.ts";
import { volume } from "./volume.ts";

export const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const defaultSource = path.resolve(packageDir, "aosabook");

/** Count from a written book, for the caller's progress message. */
export interface Book {
  pages: number;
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
  const links = new LinkIndex(pages, diagnostics);

  const body: string[] = ['<div class="contents"></div>'];
  for (const page of pages) {
    body.push(titleElement(page));
    body.push(await renderPage(page, { sourceDir, links, diagnostics }));
  }

  diagnostics.report();
  if (diagnostics.hasErrors) {
    return undefined;
  }

  await mkdir(outputDir, { recursive: true });
  await writeFile(
    htmlFile,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><meta name="volume" content="${volume}"></head><body>
${body.join("\n")}
</body></html>
`,
    "utf8",
  );
  return { pages: pages.length };
}

function usage(message: string, command: string): never {
  console.error(message);
  console.error(`Usage: ${command} -- [--source <path>]`);
  process.exit(1);
}
