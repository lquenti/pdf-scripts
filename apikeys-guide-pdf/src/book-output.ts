import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBook, type Book } from "./content.ts";

export const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const defaultGuide = path.resolve(packageDir, "../apikeys.guide");

/**
 * Parse the shared `--guide <path>` option. `command` is the npm script that
 * was invoked, so the usage message names the right one.
 */
export function parseGuideArgument(args: string[], command: string): string {
  let guide: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--guide") {
      const value = args[index + 1];
      if (!value) {
        usage("--guide needs a path", command);
      }
      guide = value;
      index += 1;
    } else if (argument.startsWith("--guide=")) {
      guide = argument.slice("--guide=".length);
    } else {
      usage(`Unknown argument "${argument}"`, command);
    }
  }

  return guide ? path.resolve(guide) : defaultGuide;
}

/**
 * Build the book and write its HTML. Returns undefined when the guide has
 * problems; they have already been printed to stderr in that case.
 */
export async function writeBookHtml(
  guideDir: string,
  output: string,
): Promise<Book | undefined> {
  const book = await buildBook(guideDir);

  if (book.problems.length > 0) {
    for (const problem of book.problems) {
      console.error(problem);
    }
    return undefined;
  }

  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, book.html, "utf8");
  return book;
}

function usage(message: string, command: string): never {
  console.error(message);
  console.error(`Usage: ${command} -- [--guide <path>]`);
  process.exit(1);
}
