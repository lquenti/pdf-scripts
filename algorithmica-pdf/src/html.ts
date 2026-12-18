import type { Element, ElementContent, Properties, Text } from "hast";

export interface RawNode {
  type: "raw";
  value: string;
}

declare module "hast" {
  interface RootContentMap {
    raw: RawNode;
  }
}

export function element(
  tagName: string,
  properties: Properties,
  children: ElementContent[],
): Element {
  return { type: "element", tagName, properties, children };
}

export function text(value: string): Text {
  return { type: "text", value };
}

export function raw(value: string): RawNode {
  return { type: "raw", value };
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
