import type { Element, ElementContent } from "hast";

// Code is passed to Pandoc as plain text. These private-use characters mark
// the parts that print.lua turns into bold and italics.
const KEYWORD = "\uE001";
const COMMENT = "\uE002";
const END = "\uE003";

/** Classes that the website uses for colours; only two matter in print. */
const tokens: Record<string, string> = {
  kw: KEYWORD,
  co: COMMENT,
  amp: "",
  bn: "",
  caps: "",
  ch: "",
  dt: "",
  dv: "",
  er: "",
  fl: "",
  fu: "",
  ot: "",
  st: "",
};

/** The text of a code block with marks around keywords and comments. */
export function codeText(
  node: Element,
  fail: (node: ElementContent, message: string) => void,
): string {
  let lines = [""];
  let column = 0;

  const add = (value: string, mark: string) => {
    value.split("\n").forEach((part, index) => {
      if (index > 0) {
        lines.push("");
        column = 0;
      }
      let out = "";
      for (const char of part) {
        const width = char === "\t" ? 8 - (column % 8) : 1;
        out += char === "\t" ? " ".repeat(width) : char;
        column += width;
      }
      // Marks never go over the end of a line or around its indentation.
      const indent = /^\s*/.exec(out)?.[0] ?? "";
      const rest = out.slice(indent.length);
      lines[lines.length - 1] += mark && rest ? indent + mark + rest + END : out;
    });
  };

  const visit = (nodes: ElementContent[], mark: string) => {
    for (const child of nodes) {
      if (child.type === "text") add(child.value, mark);
      else if (child.type === "element") {
        const [name] = (child.properties.className as string[] | undefined) ?? [];
        if (child.tagName === "code") visit(child.children, mark);
        else if (child.tagName === "span" && name && Object.hasOwn(tokens, name)) {
          visit(child.children, tokens[name] || mark);
        } else if (child.tagName !== "br") {
          // Line breaks stand in front of a normal line end, so they add nothing.
          fail(child, `unknown markup in code: <${child.tagName} class="${name ?? ""}">`);
        }
      }
    }
  };
  visit(node.children, "");

  lines = lines.map((line) => line.trimEnd());
  while (lines.length > 0 && lines[0] === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}
