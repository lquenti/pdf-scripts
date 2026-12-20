import type { Element, ElementContent, Text } from "hast";
import { hasClass } from "./pages.ts";

// Elements that start a new run of text.
const blocks = new Set(
  "p li ul ol blockquote div table thead tbody tr td th h1 h2 h3 h4 dt dd figure figcaption caption pre".split(" "),
);

/** Print-style quotes, dashes and ellipses in all text below a node. */
export function smarten(root: { children: ElementContent[] }): void {
  let before = " ";
  let inTable = false;

  function visit(node: ElementContent): void {
    if (node.type === "text") return smartenText(node);
    if (node.type !== "element") return;
    if (node.tagName === "pre") return;
    if (["code", "img"].includes(node.tagName) || hasClass(node, "math")) {
      before = "x";
      return;
    }
    if (blocks.has(node.tagName) || node.tagName === "br") before = " ";
    if (node.tagName === "table") inTable = true;
    node.children.forEach(visit);
    if (node.tagName === "table") inTable = false;
    if (blocks.has(node.tagName)) before = " ";
  }

  function smartenText(node: Text): void {
    const value = node.value
      .replaceAll(/\s--\s/g, "—")
      .replaceAll("...", "…");
    let out = "";
    for (let at = 0; at < value.length; at += 1) {
      const char = value[at];
      const after = value[at + 1] ?? "";
      const opens = /[\s([{—–“‘-]/.test(before) && !/\s/.test(after);
      // Quotes in tables mostly belong to code; only apostrophes are certain.
      const isCode = inTable && (char === '"' || !/\p{L}/u.test(before) || !/\p{L}/u.test(after));
      if (isCode) out += char;
      else if (char === '"') out += opens ? "“" : "”";
      else if (char === "'") {
        // An apostrophe also starts a shortened year.
        out += opens && !/\d/.test(after) ? "‘" : "’";
      } else out += char;
      before = out[out.length - 1];
    }
    node.value = out;
  }

  root.children.forEach(visit);
}

/** Plain text in print style, for titles. */
export function smartText(value: string): string {
  const node: Element = {
    type: "element",
    tagName: "p",
    properties: {},
    children: [{ type: "text", value }],
  };
  smarten({ children: [node] });
  return (node.children[0] as Text).value;
}
