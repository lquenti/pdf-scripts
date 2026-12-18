import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBook } from "./content.ts";
import { BookError } from "./error.ts";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultGuide = path.resolve(packageDir, "../apikeys.guide");

async function main(): Promise<void> {
  const guideDir = parseGuideArgument(process.argv.slice(2));
  const book = await buildBook(guideDir);

  if (book.problems.length > 0) {
    for (const problem of book.problems) {
      console.error(problem);
    }
    process.exitCode = 1;
    return;
  }

  const output = path.join(packageDir, "dist/book.html");
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, book.html, "utf8");

  const chapterCount = book.sections.reduce(
    (sum, section) => sum + section.chapters.length,
    0,
  );
  console.log(`Wrote ${output} (${chapterCount} chapters)`);
}

function parseGuideArgument(args: string[]): string {
  let guide: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--guide") {
      const value = args[index + 1];
      if (!value) {
        usage("--guide needs a path");
      }
      guide = value;
      index += 1;
    } else if (argument.startsWith("--guide=")) {
      guide = argument.slice("--guide=".length);
    } else {
      usage(`Unknown argument "${argument}"`);
    }
  }

  return guide ? path.resolve(guide) : defaultGuide;
}

function usage(message: string): never {
  console.error(message);
  console.error("Usage: npm run html -- [--guide <path>]");
  process.exit(1);
}

main().catch((error: unknown) => {
  if (error instanceof BookError) {
    console.error(`${error.file}:${error.line}: ${error.message}`);
    process.exit(1);
  }
  throw error;
});
