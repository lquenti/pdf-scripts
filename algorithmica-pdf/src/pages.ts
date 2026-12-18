import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Diagnostics } from "./error.ts";
import { readFrontmatter, type Frontmatter } from "./frontmatter.ts";
import { preparePage, type PreparedPage } from "./preprocess.ts";

export interface Page {
  file: string;
  relative: string;
  kind: "chapter" | "section";
  id: string;
  url: string;
  title: string;
  weight?: number;
  aliases: string[];
  prepared: PreparedPage;
}

export interface Chapter extends Page {
  sections: Page[];
}

export interface BookPlan {
  title: string;
  chapters: Chapter[];
}

interface PageFiles {
  file: string;
  relative: string;
}

export async function discoverBook(
  sourceDir: string,
  diagnostics: Diagnostics,
): Promise<BookPlan> {
  const hpcDir = path.join(sourceDir, "content", "english", "hpc");
  let entries: Dirent[];
  try {
    entries = await readdir(hpcDir, { withFileTypes: true });
  } catch {
    diagnostics.error(hpcDir, 1, "Book source directory not found");
    return { title: "", chapters: [] };
  }

  const frontmatterCache = new Map<string, Frontmatter>();
  const frontmatterOf = async (file: string): Promise<Frontmatter | undefined> => {
    const cached = frontmatterCache.get(file);
    if (cached) {
      return cached;
    }
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      return undefined;
    }
    const parsed = readFrontmatter(file, text, diagnostics).frontmatter;
    frontmatterCache.set(file, parsed);
    return parsed;
  };

  const rootIndex = path.join(hpcDir, "_index.md");
  const root = await readPage(rootIndex, "_index.md", "chapter", hpcDir, diagnostics, false);
  if (!root || root.title === "") {
    diagnostics.error(rootIndex, 1, "The book needs a title in _index.md");
  }

  const excluded = async (relative: string, frontmatter: Frontmatter): Promise<boolean> => {
    if (frontmatter.draft) {
      return true;
    }
    const parts = path.posix.dirname(relative).split("/").filter((part) => part !== ".");
    for (let length = 1; length <= parts.length; length += 1) {
      const index = path.join(hpcDir, ...parts.slice(0, length), "_index.md");
      const parent = await frontmatterOf(index);
      if (parent?.draft) {
        return true;
      }
    }
    return false;
  };

  const chapters: Chapter[] = [];
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .sort((left, right) => left.name.localeCompare(right.name, "en"));

  for (const directory of directories) {
    const chapterDir = path.join(hpcDir, directory.name);
    const indexFile = path.join(chapterDir, "_index.md");
    const indexFrontmatter = await frontmatterOf(indexFile);

    if (!indexFrontmatter) {
      for (const nested of await markdownFiles(chapterDir)) {
        const relative = path.posix.relative(hpcDir, nested);
        const frontmatter = await frontmatterOf(nested);
        if (frontmatter && !(await excluded(relative, frontmatter))) {
          diagnostics.error(nested, 1, "Folder with content has no _index.md");
        }
      }
      continue;
    }

    if (indexFrontmatter.draft) {
      continue;
    }

    const chapter = await readPage(
      indexFile,
      path.posix.join(directory.name, "_index.md"),
      "chapter",
      chapterDir,
      diagnostics,
      true,
    );
    if (!chapter) {
      continue;
    }

    const sections: Page[] = [];
    const chapterEntries = await readdir(chapterDir, { withFileTypes: true });
    const files = chapterEntries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .sort((left, right) => left.name.localeCompare(right.name, "en"));

    for (const file of files) {
      if (file.name === "_index.md") {
        continue;
      }
      const full = path.join(chapterDir, file.name);
      const frontmatter = await frontmatterOf(full);
      if (!frontmatter) {
        continue;
      }
      if (await excluded(path.posix.join(directory.name, file.name), frontmatter)) {
        continue;
      }
      const section = await readPage(
        full,
        path.posix.join(directory.name, file.name),
        "section",
        hpcDir,
        diagnostics,
        true,
      );
      if (section) {
        sections.push(section);
      }
    }

    for (const nested of chapterEntries.filter((entry) => entry.isDirectory())) {
      for (const nestedFile of await markdownFiles(path.join(chapterDir, nested.name))) {
        const relative = path.posix.relative(hpcDir, nestedFile);
        const frontmatter = await frontmatterOf(nestedFile);
        if (frontmatter && !(await excluded(relative, frontmatter))) {
          diagnostics.error(nestedFile, 1, "Page is in a folder nested too deeply");
        }
      }
    }

    sections.sort(comparePages);
    chapters.push({ ...chapter, sections });
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === "_index.md") {
      continue;
    }
    const file = path.join(hpcDir, entry.name);
    const frontmatter = await frontmatterOf(file);
    if (frontmatter && !(await excluded(entry.name, frontmatter))) {
      diagnostics.error(file, 1, "Page is directly in the book root");
    }
  }

  chapters.sort(comparePages);
  return { title: root?.title ?? "", chapters };
}

async function readPage(
  file: string,
  relative: string,
  kind: "chapter" | "section",
  hpcDir: string,
  diagnostics: Diagnostics,
  requireTitle: boolean,
): Promise<Page | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    diagnostics.error(file, 1, "File not found");
    return undefined;
  }

  const { frontmatter } = readFrontmatter(file, text, diagnostics);
  if (requireTitle && (!frontmatter.title || frontmatter.title.trim() === "")) {
    diagnostics.error(file, 1, "Missing title in frontmatter");
  }

  const prepared = preparePage(text, file, diagnostics);
  const relativePosix = relative.split(path.sep).join("/");
  const id = pageId(relativePosix, kind);
  const url = pageUrl(relativePosix, kind);

  return {
    file,
    relative: relativePosix,
    kind,
    id,
    url,
    title: frontmatter.title ?? "",
    weight: frontmatter.weight,
    aliases: frontmatter.aliases,
    prepared,
  };
}

function pageId(relative: string, kind: "chapter" | "section"): string {
  const parts = relative.split("/").filter(Boolean);
  if (kind === "chapter") {
    return parts[0] ?? "";
  }
  const chapter = parts[0] ?? "";
  const name = (parts[parts.length - 1] ?? "").replace(/\.md$/, "");
  return `${chapter}--${name}`;
}

function pageUrl(relative: string, kind: "chapter" | "section"): string {
  const parts = relative.split("/").filter(Boolean);
  if (kind === "chapter") {
    return `/hpc/${parts[0]}/`;
  }
  const chapter = parts[0] ?? "";
  const name = (parts[parts.length - 1] ?? "").replace(/\.md$/, "");
  return `/hpc/${chapter}/${name}/`;
}

function comparePages(left: Page, right: Page): number {
  const leftWeight = left.weight === undefined || left.weight === 0 ? Infinity : left.weight;
  const rightWeight = right.weight === undefined || right.weight === 0 ? Infinity : right.weight;
  if (leftWeight !== rightWeight) {
    return leftWeight - rightWeight;
  }
  return left.title.localeCompare(right.title, "en");
}

async function markdownFiles(directory: string): Promise<string[]> {
  const result: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await markdownFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      result.push(full);
    }
  }
  return result;
}
