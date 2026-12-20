import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Diagnostics } from "./error.ts";
import type { CodeTag, Page } from "./pages.ts";

// Follows source_file_parser.dart, snippet.dart and location.dart from the
// book's own tool. Comments in the Java and C files mark in which snippet each
// line appears and in which one it is removed again.

/** The function or type around a line of code. */
class Location {
  readonly parent: Location | undefined;
  readonly kind: string;
  name: string | undefined;
  readonly signature: string | undefined;
  readonly declarationOnly: boolean;

  constructor(
    parent: Location | undefined,
    kind: string,
    name?: string,
    signature?: string,
    declarationOnly = false,
  ) {
    this.parent = parent;
    this.kind = kind;
    this.name = name;
    this.signature = signature;
    this.declarationOnly = declarationOnly;
  }

  get isFunction(): boolean {
    return ["constructor", "function", "method"].includes(this.kind);
  }

  get depth(): number {
    return 1 + (this.parent?.depth ?? 0);
  }

  equals(other: Location | undefined): boolean {
    return this.kind === other?.kind && this.name === other.name;
  }

  popToDepth(depth: number): Location {
    let location: Location = this;
    while (location.depth > depth + 1 && location.parent) {
      location = location.parent;
    }
    return location;
  }
}

interface SourceLine {
  text: string;
  number: number;
  location: Location;
  start: CodeTag;
  end: CodeTag | undefined;
}

interface SourceFile {
  /** Path as printed in the book. */
  name: string;
  /** Path relative to the source, for error messages. */
  path: string;
  language: string;
  lines: SourceLine[];
}

/** Part of a label; names of files, functions and types are emphasised. */
export type LabelPart = string | { em: string };

export interface Snippet {
  language: string;
  before: string[];
  /** A line from before that only gets a trailing comma, including the comma. */
  commaLine: string | undefined;
  added: string[];
  after: string[];
  /** Where the code goes, e.g. file, function and number of replaced lines. */
  label: LabelPart[][];
}

const CHAPTER = "([A-Z][A-Za-z\\s]+)";
const NAME = "([-a-z0-9]+)";
const blockPattern = new RegExp(
  `^/\\* ${CHAPTER} ${NAME} < ${CHAPTER} ${NAME}$`,
);
const blockSnippetPattern = new RegExp(`^/\\* < ${NAME}$`);
const beginPattern = new RegExp(`^//> (?:${CHAPTER} )?${NAME}$`);
const endPattern = new RegExp(`^//< (?:${CHAPTER} )?${NAME}$`);

const constructorPattern = /^ {2}([A-Z][a-z]\w+)\(/;
const functionPattern = /(\w+)>*\*? (\w+)\(([^)]*)/;
const variablePattern = /^\w+\*? (\w+)(;| = )/;
const structPattern = /^struct (\w+)? {$/;
const typePattern =
  /(?:public )?(?:abstract )?(class|enum|interface) ([A-Z]\w+)/;
const namedTypedefPattern = /^typedef (enum|struct|union) (\w+) {$/;
const unnamedTypedefPattern = /^typedef (enum|struct|union) {$/;
const typedefNamePattern = /^\} (\w+);$/;
const notReturnTypes = ["new", "return", "throw"];

/** Read all source files and cut them into the snippets the pages ask for. */
export async function readSnippets(
  sourceDir: string,
  pages: Page[],
  diagnostics: Diagnostics,
): Promise<Map<CodeTag, Snippet>> {
  const lines = new Map<CodeTag, { file: SourceFile; lines: Set<number> }>();

  for (const language of ["java", "c"]) {
    const root = path.join(sourceDir, language);
    const names = await readdir(root, { recursive: true });
    for (const name of names.sort()) {
      if (!/\.(c|h|java)$/.test(name)) continue;
      const code = await readFile(path.join(root, name), "utf8");
      const file = parseSourceFile(
        code,
        `${language}/${name}`,
        name.replace("com/craftinginterpreters/", ""),
        language,
        pages,
        diagnostics,
      );
      file.lines.forEach((line, index) => {
        for (const tag of [line.start, line.end]) {
          if (!tag || tag.name === "omit") continue;
          const entry = lines.get(tag) ?? { file, lines: new Set() };
          if (entry.file !== file) {
            diagnostics.error(
              file.path,
              line.number,
              `snippet "${tag.name}" is also in ${entry.file.path}`,
            );
          }
          entry.lines.add(index);
          lines.set(tag, entry);
        }
      });
    }
  }

  const snippets = new Map<CodeTag, Snippet>();
  for (const [tag, { file, lines: indexes }] of lines) {
    const snippet = cutSnippet(file, tag, [...indexes]);
    if (snippet) snippets.set(tag, snippet);
    else {
      diagnostics.error(
        file.path,
        file.lines[Math.min(...indexes)].number,
        `snippet "${tag.name}" only removes lines`,
      );
    }
  }
  return snippets;
}

function parseSourceFile(
  code: string,
  filePath: string,
  name: string,
  language: string,
  pages: Page[],
  diagnostics: Diagnostics,
): SourceFile {
  const file: SourceFile = { name, path: filePath, language, lines: [] };
  const lines = code.split(/\r?\n/).map((line) => line.trimEnd());
  if (lines.at(-1) === "") lines.pop();

  const states: { start: CodeTag; end?: CodeTag }[] = [];
  let location = new Location(undefined, "file", name);
  let beforeBlock = location;
  let unnamedTypedef: Location | undefined;
  let number = 0;

  function findTag(title: string | undefined, tagName: string): CodeTag {
    const page = title
      ? pages.find((candidate) => candidate.title === title)
      : states.at(-1)?.start.page;
    if (!page) {
      throw new Error(
        `${filePath}:${number}: ${title ? `unknown chapter "${title}"` : "snippet outside a chapter"}`,
      );
    }
    // Placeholders for code that never shows up in the book.
    if (tagName === "omit" || tagName === "not-yet") {
      const index = tagName === "omit" ? 9998 : 9999;
      return { page, name: "omit", index, before: 0, after: 0, showLocation: false };
    }
    const tag = page.tags.get(tagName);
    if (!tag) {
      throw new Error(
        `${filePath}:${number}: ${page.file} has no snippet "${tagName}"`,
      );
    }
    return tag;
  }

  /** Handle snippet markers. Returns false for a normal line of code. */
  function updateState(line: string): boolean {
    let match = blockPattern.exec(line);
    if (match) {
      states.push({
        start: findTag(match[1], match[2]),
        end: findTag(match[3], match[4]),
      });
      beforeBlock = location;
      return true;
    }
    match = blockSnippetPattern.exec(line);
    if (match) {
      const end = findTag(undefined, match[1]);
      states.push({ start: states[states.length - 1].start, end });
      beforeBlock = location;
      return true;
    }
    if (line.trim() === "*/" && states.at(-1)?.end) {
      location = beforeBlock;
      states.pop();
      return true;
    }
    match = beginPattern.exec(line);
    if (match) {
      states.push({ start: findTag(match[1], match[2]) });
      return true;
    }
    match = endPattern.exec(line);
    if (match) {
      const top = states.pop();
      if (!top || (top.start.name !== match[2] && top.start.name !== "omit")) {
        diagnostics.error(filePath, number, `unexpected end of "${match[2]}"`);
      }
      return true;
    }
    if (/^\s*(\/\/[<>]|\/\* <)/.test(line)) {
      diagnostics.error(filePath, number, `unknown snippet marker "${line}"`);
    }
    return false;
  }

  function enter(line: string): void {
    const plain = !line.includes("//") && !line.includes('"');
    const func = functionPattern.exec(line);
    const type = typePattern.exec(line);
    let match: RegExpExecArray | null;
    if (
      func &&
      plain &&
      !line.includes("#define") &&
      !notReturnTypes.includes(func[1])
    ) {
      const declarationOnly =
        line.endsWith(";") ||
        (line.endsWith(",") && !!lines[number]?.endsWith(";"));
      const kind = language === "java" ? "method" : "function";
      location = new Location(location, kind, func[2], func[3], declarationOnly);
    } else if ((match = constructorPattern.exec(line))) {
      location = new Location(location, "constructor", match[1]);
    } else if (type) {
      if (plain) location = new Location(location, type[1], type[2]);
    } else if ((match = structPattern.exec(line)) && match[1]) {
      location = new Location(location, "struct", match[1]);
    } else if ((match = namedTypedefPattern.exec(line))) {
      location = new Location(location, match[1], match[2]);
    } else if ((match = unnamedTypedefPattern.exec(line))) {
      location = new Location(location, match[1]);
      unnamedTypedef = location;
    } else if ((match = variablePattern.exec(line))) {
      location = new Location(location, "variable", match[1]);
    }
  }

  function leave(line: string): void {
    const typedefName = typedefNamePattern.exec(line);
    if (typedefName) {
      if (unnamedTypedef) unnamedTypedef.name = typedefName[1];
      unnamedTypedef = undefined;
      location = location.parent ?? location;
    }
    if (line.startsWith("}")) location = location.popToDepth(0);
    else if (line.startsWith("  }")) location = location.popToDepth(1);
    else if (line.startsWith("    }")) location = location.popToDepth(2);

    if (location.declarationOnly) location = location.parent ?? location;
    if (location.kind === "variable") location = location.parent ?? location;
    // The book has a single class that fits on one line.
    if (line.includes("class ParseError")) location = location.parent ?? location;
  }

  for (const line of lines) {
    number += 1;
    enter(line);
    if (!updateState(line)) {
      const state = states.at(-1);
      if (!state) {
        throw new Error(`${filePath}:${number}: code outside any snippet`);
      }
      file.lines.push({
        text: line,
        number,
        location,
        start: state.start,
        end: state.end,
      });
    }
    leave(line);
  }
  // The snippet around a whole file is not closed.
  if (states.length > 1) {
    diagnostics.error(
      filePath,
      number,
      `snippet "${states[states.length - 1].start.name}" is never closed`,
    );
  }
  return file;
}

function compareTags(a: CodeTag, b: CodeTag): number {
  return a.page.ordinal - b.page.ordinal || a.index - b.index;
}

function cutSnippet(
  file: SourceFile,
  tag: CodeTag,
  indexes: number[],
): Snippet | undefined {
  const present = (line: SourceLine) =>
    compareTags(tag, line.start) >= 0 &&
    !(line.end && compareTags(tag, line.end) >= 0);

  const own = indexes.sort((a, b) => a - b);
  const addedLines = own.filter((index) => file.lines[index].start === tag);
  if (addedLines.length === 0) return undefined;
  const added = addedLines.map((index) => file.lines[index].text);
  const removed = own
    .filter((index) => file.lines[index].end === tag)
    .map((index) => file.lines[index].text);

  const first = addedLines[0];
  const preceding = file.lines.slice(0, first).filter(present);
  const following = file.lines.slice(own[own.length - 1] + 1).filter(present);
  const before = tag.before ? preceding.slice(-tag.before) : [];
  const after = following.slice(0, tag.after);

  // The most deeply nested location in the few lines before.
  let previous: Location | undefined;
  for (const line of preceding.slice(-5).reverse()) {
    if (!previous || line.location.depth > previous.depth) {
      previous = line.location;
    }
  }

  let location = file.lines[first].location;
  if (preceding.length === 0) {
    location = new Location(undefined, following.length > 0 ? "top" : "new");
  }

  let commaLine: string | undefined;
  if (removed.length > 0 && added[0] === `${removed[removed.length - 1]},`) {
    commaLine = added.shift();
    removed.pop();
  }

  const label: LabelPart[][] = [[{ em: file.name }]];
  const place = describe(location, previous, removed.length > 0);
  if (place) label.push(place);
  if (removed.length > 0) {
    const verb = added.length > 0 ? "replace" : "remove";
    label.push([
      `${verb} ${removed.length} line${removed.length === 1 ? "" : "s"}`,
    ]);
  }
  if (commaLine) label.push(["add ", { em: "“,”" }, " to previous line"]);

  return {
    language: file.language,
    before: before.map((line) => line.text),
    commaLine,
    added,
    after: after.map((line) => line.text),
    label,
  };
}

/** Where a snippet goes, in words. The order of the cases matters. */
function describe(
  here: Location,
  previous: Location | undefined,
  replaces: boolean,
): LabelPart[] | undefined {
  const name = { em: here.name ?? "" };
  const inside = previous && here.equals(previous);

  if (here.kind === "new") return ["create new file"];
  if (here.kind === "top") return ["add to top of file"];
  if (here.kind === "class" && here.parent?.kind === "class") {
    return ["nest inside class ", { em: here.parent.name ?? "" }];
  }
  if (here.isFunction && inside) {
    // The one place where the book adds an overload right after its namesake.
    if (here.name === "resolve" && here.signature === "Expr expr") {
      return ["add after ", name, `(${previous.signature})`];
    }
    return ["in ", name, "()"];
  }
  if (here.isFunction && replaces) return [`${here.kind} `, name, "()"];
  if (!previous) return undefined;

  const previousName = { em: previous.name ?? "" };
  if (here.parent?.equals(previous) && previous.kind !== "file") {
    return [`in ${previous.kind} `, previousName];
  }
  if (inside && here.kind !== "file") return [`in ${here.kind} `, name];
  if (previous.isFunction) return ["add after ", previousName, "()"];
  if (previous.kind !== "file") {
    return [`add after ${previous.kind} `, previousName];
  }
  return undefined;
}
