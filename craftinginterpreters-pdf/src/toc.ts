import { readFile } from "node:fs/promises";
import path from "node:path";

/** Parts with their page titles, in book order. The first part is the front matter. */
export type TableOfContents = [part: string, titles: string[]][];

interface Token {
  kind: "word" | "string" | "symbol";
  value: string;
  line: number;
}

export const tocFile = "tool/lib/src/book.dart";

/**
 * The order and titles of all pages only exist as a constant map in the book's
 * own build tool, so this reads that map literal from the Dart source.
 */
export async function readTableOfContents(
  sourceDir: string,
): Promise<TableOfContents> {
  const code = await readFile(path.join(sourceDir, tocFile), "utf8");
  const tokens = tokenize(code);
  let at = tokens.findIndex(
    (token, index) =>
      token.value === "_tableOfContents" && tokens[index + 1]?.value === "=",
  );
  if (at < 0) {
    throw new Error(`${tocFile}:1: no _tableOfContents constant found`);
  }
  at += 2;

  function next(kind: Token["kind"], value?: string): string {
    const token = tokens[at];
    if (!token || token.kind !== kind || (value && token.value !== value)) {
      const line = token?.line ?? tokens.at(-1)?.line ?? 1;
      throw new Error(
        `${tocFile}:${line}: expected ${value ?? kind}, found ${token?.value ?? "end of file"}`,
      );
    }
    at += 1;
    return token.value;
  }
  function accept(value: string): boolean {
    if (tokens[at]?.kind === "symbol" && tokens[at].value === value) {
      at += 1;
      return true;
    }
    return false;
  }

  const toc: TableOfContents = [];
  next("symbol", "{");
  while (!accept("}")) {
    const part = next("string");
    next("symbol", ":");
    next("symbol", "[");
    const titles: string[] = [];
    while (!accept("]")) {
      titles.push(next("string"));
      if (!accept(",")) {
        next("symbol", "]");
        break;
      }
    }
    toc.push([part, titles]);
    if (!accept(",")) {
      next("symbol", "}");
      break;
    }
  }
  return toc;
}

function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  let line = 1;
  let at = 0;
  while (at < code.length) {
    const char = code[at];
    if (char === "\n") {
      line += 1;
      at += 1;
    } else if (code.startsWith("//", at)) {
      while (at < code.length && code[at] !== "\n") at += 1;
    } else if (char === "'" || char === '"') {
      let value = "";
      at += 1;
      while (at < code.length && code[at] !== char && code[at] !== "\n") {
        if (code[at] === "\\") at += 1;
        value += code[at];
        at += 1;
      }
      at += 1;
      tokens.push({ kind: "string", value, line });
    } else if (/\w/.test(char)) {
      let value = "";
      while (at < code.length && /\w/.test(code[at])) {
        value += code[at];
        at += 1;
      }
      tokens.push({ kind: "word", value, line });
    } else {
      if (char.trim()) tokens.push({ kind: "symbol", value: char, line });
      at += 1;
    }
  }
  return tokens;
}
