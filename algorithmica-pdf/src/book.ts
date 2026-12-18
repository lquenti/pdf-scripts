import path from "node:path";
import {
  packageDir,
  parseSourceArgument,
  writeBookHtml,
} from "./book-output.ts";

async function main(): Promise<void> {
  const source = parseSourceArgument(process.argv.slice(2), "npm run html");
  const distDir = path.join(packageDir, "dist");
  const htmlFile = path.join(distDir, "book.html");

  const book = await writeBookHtml(source, distDir);
  if (!book) {
    process.exitCode = 1;
    return;
  }

  console.log(
    `Wrote ${htmlFile} (${book.chapters} chapters, ${book.sections} sections, ${book.figures} figures)`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
