import { parse as parseYaml } from "yaml";
import type { Diagnostics } from "./error.ts";

export interface Frontmatter {
  title?: string;
  weight?: number;
  draft: boolean;
  aliases: string[];
}

export interface SplitPage {
  frontmatter: Frontmatter;
  /** The page text with the frontmatter block left in place. */
  text: string;
}

/**
 * Read the YAML frontmatter of a page. The returned text is the whole page, so
 * that markdown positions keep their original line numbers.
 */
export function readFrontmatter(
  file: string,
  text: string,
  diagnostics: Diagnostics,
): SplitPage {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") {
    diagnostics.error(file, 1, "Missing YAML frontmatter");
    return { frontmatter: emptyFrontmatter(), text };
  }

  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === "---") {
      end = index;
      break;
    }
  }
  if (end === -1) {
    diagnostics.error(file, 1, "Unclosed YAML frontmatter");
    return { frontmatter: emptyFrontmatter(), text };
  }

  let value: unknown;
  try {
    value = parseYaml(lines.slice(1, end).join("\n"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    diagnostics.error(file, 1, `Invalid frontmatter: ${message}`);
    return { frontmatter: emptyFrontmatter(), text };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    diagnostics.error(file, 1, "Frontmatter must be a YAML mapping");
    return { frontmatter: emptyFrontmatter(), text };
  }

  const record = value as Record<string, unknown>;
  const frontmatter = emptyFrontmatter();

  if (record.title !== undefined) {
    if (typeof record.title !== "string") {
      diagnostics.error(file, 1, "Frontmatter title must be a string");
    } else {
      frontmatter.title = record.title;
    }
  }

  if (record.weight !== undefined) {
    if (typeof record.weight !== "number" || !Number.isFinite(record.weight)) {
      diagnostics.error(file, 1, "Frontmatter weight must be a number");
    } else {
      frontmatter.weight = record.weight;
    }
  }

  if (record.draft !== undefined) {
    if (record.draft === true || record.draft === "true") {
      frontmatter.draft = true;
    } else if (record.draft !== false && record.draft !== "false") {
      diagnostics.error(file, 1, "Frontmatter draft must be a boolean");
    }
  }

  if (record.aliases !== undefined) {
    const aliases = record.aliases;
    if (typeof aliases === "string") {
      frontmatter.aliases.push(aliases);
    } else if (Array.isArray(aliases)) {
      for (const alias of aliases) {
        if (typeof alias !== "string") {
          diagnostics.error(file, 1, "Frontmatter aliases must be strings");
        } else {
          frontmatter.aliases.push(alias);
        }
      }
    } else {
      diagnostics.error(file, 1, "Frontmatter aliases must be a string or a list");
    }
  }

  return { frontmatter, text };
}

export function emptyFrontmatter(): Frontmatter {
  return { draft: false, aliases: [] };
}

export function isDraft(frontmatter: Frontmatter): boolean {
  return frontmatter.draft;
}
