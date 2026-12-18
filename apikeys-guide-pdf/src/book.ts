import path from "node:path";
import {
  packageDir,
  parseGuideArgument,
  writeBookHtml,
} from "./book-output.ts";
import { BookError } from "./error.ts";

async function main(): Promise<void> {
  const guideDir = parseGuideArgument(process.argv.slice(2), "npm run html");
  const output = path.join(packageDir, "dist/book.html");
  const book = await writeBookHtml(guideDir, output);

  if (!book) {
    process.exitCode = 1;
    return;
  }

  const chapterCount = book.sections.reduce(
    (sum, section) => sum + section.chapters.length,
    0,
  );
  console.log(`Wrote ${output} (${chapterCount} chapters)`);
}

main().catch((error: unknown) => {
  if (error instanceof BookError) {
    console.error(`${error.file}:${error.line}: ${error.message}`);
    process.exit(1);
  }
  throw error;
});
