// Code is passed to Pandoc as plain text. These private-use characters mark
// the parts that print.lua turns into bold, italics and footnote marks.
export const KEYWORD = "\uE001";
export const COMMENT = "\uE002";
export const COMMA = "\uE003";
export const END = "\uE004";
export const NOTE = "\uE005";

const words = (list: string) => new Set(list.split(" "));
const none = new Set<string>();

const c = words(
  "break case const continue default do else enum extern false for goto if " +
    "inline return sizeof static struct switch true typedef union while",
);

// Keywords by language, as the website highlights them.
const languages: Record<string, Set<string>> = {
  c,
  "c++": c,
  ebnf: none,
  java: words(
    "abstract assert break case catch class const continue default do else " +
      "enum extends false final finally for goto if implements import " +
      "instanceof interface native new null package private protected public " +
      "return static strictfp super switch synchronized this throw throws " +
      "transient true try volatile while",
  ),
  js: words(
    "break case catch class const continue debugger default delete do else " +
      "export extends finally for function if import in instanceof let new " +
      "return super switch this throw try typeof var void while with yield",
  ),
  lisp: none,
  lox: words(
    "and class else false fun for if nil or print return super this true var while",
  ),
  lua: none,
  python: words(
    "and as assert break class continue def del elif else except exec finally " +
      "for from global if import in is lambda not or pass print raise range " +
      "return try while with yield",
  ),
  ruby: words(
    "BEGIN END alias and begin break case class def do else elsif end ensure " +
      "false for if in lambda module next nil not or redo rescue retry return " +
      "self super then true undef unless until when while yield",
  ),
  text: none,
};

export function knowsLanguage(language: string): boolean {
  return Object.hasOwn(languages, language);
}

/** Mark keywords and comments in one line of code. */
export function highlight(line: string, language: string): string {
  const keywords = languages[language];
  const isC = language === "c" || language === "c++";
  if (language === "text") return line;
  let out = "";
  let at = 0;

  while (at < line.length) {
    const start = at;
    const char = line[at];
    if (line.startsWith("//", at)) {
      return `${out}${COMMENT}${line.slice(at)}${END}`;
    }
    if (char === '"' || (char === "'" && (isC || language === "java"))) {
      at += 1;
      while (at < line.length && line[at] !== char) {
        at += line[at] === "\\" ? 2 : 1;
      }
      at += 1;
      out += line.slice(start, at);
    } else if (/\w/.test(char)) {
      while (at < line.length && /\w/.test(line[at])) at += 1;
      const word = line.slice(start, at);
      out += keywords.has(word) ? KEYWORD + word + END : word;
    } else if (char === "#" && isC) {
      // Preprocessor lines stay plain, apart from a comment at the end.
      const comment = line.indexOf("//", at);
      at = comment < 0 ? line.length : comment;
      out += line.slice(start, at);
    } else {
      out += char;
      at += 1;
    }
  }
  return out;
}
