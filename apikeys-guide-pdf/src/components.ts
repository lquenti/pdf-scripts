import type { Element, ElementContent, Properties, Text } from "hast";
import type { Handler, Handlers, State } from "mdast-util-to-hast";
import type {
  MdxJsxAttribute,
  MdxJsxFlowElement,
  MdxJsxTextElement,
} from "mdast-util-mdx-jsx";
import type { Expression, ObjectExpression, Program } from "estree";
import type { Position } from "unist";
import { toString } from "mdast-util-to-string";
import { fail } from "./error.ts";
import type { KeySegment } from "./key-anatomy.ts";
import { rewriteLink, type RewrittenLink } from "./links.ts";

export interface InternalLinkUse {
  target: string;
  file: string;
  line: number;
}

export interface CoverTexts {
  title?: string;
  subtitle?: string;
}

export interface RenderContext {
  file: string;
  articleId: string;
  links: InternalLinkUse[];
  slugger: { slug(value: string): string };
  addId: (id: string, file: string, line: number) => void;
  keyAnatomy: KeySegment[];
  cover: CoverTexts;
}

type JsxElement = MdxJsxFlowElement | MdxJsxTextElement;

/** Component and MDX-specific handlers. General markdown handlers live in content.ts. */
export function createComponentHandlers(context: RenderContext): Handlers {
  const jsx: Handler = (state, node) =>
    renderJsx(context, state, node as JsxElement);

  const expression: Handler = (_state, node) => {
    const program = (node.data as { estree?: Program } | undefined)?.estree;
    // MDX turns {/* comments */} into an expression whose ESTree body is empty.
    if (program && program.body.length === 0) {
      return undefined;
    }
    fail(
      context.file,
      lineOf(node),
      "JavaScript expressions in prose are not supported",
    );
  };

  const esm: Handler = (_state, node) => {
    fail(context.file, lineOf(node), "ESM imports and exports are not supported");
  };

  return {
    mdxJsxFlowElement: jsx,
    mdxJsxTextElement: jsx,
    mdxFlowExpression: expression,
    mdxTextExpression: expression,
    mdxjsEsm: esm,
  };
}

function renderJsx(
  context: RenderContext,
  state: State,
  node: JsxElement,
): ElementContent[] | ElementContent | undefined {
  const name = node.name;
  if (!name) {
    fail(context.file, lineOf(node), "JSX fragments are not supported");
  }

  switch (name) {
    case "TLDR": {
      assertAttributes(node, [], context);
      return element("div", { className: ["tldr"] }, state.all(node));
    }
    case "FAQ":
      return renderFaq(context, node);
    case "HowTo":
      return renderHowTo(context, node);
    case "YouTubeEmbed":
      return renderYouTube(context, node);
    case "KeyAnatomy":
      assertAttributes(node, [], context);
      return renderKeyAnatomy(context.keyAnatomy);
    case "HomeTitle":
    case "SectionGrid":
    case "HomeCTA":
      assertAttributes(node, [], context);
      return undefined;
    default:
      break;
  }

  if (!/^[a-z]/.test(name)) {
    fail(context.file, lineOf(node), `Unknown component <${name}>`);
  }

  return renderHtmlElement(context, state, node);
}

function renderHtmlElement(
  context: RenderContext,
  state: State,
  node: JsxElement,
): ElementContent[] | undefined {
  const name = node.name;

  if (name === "span") {
    assertAttributes(node, ["class", "className", "data-updated"], context);
    if (!classNames(node).includes("akg-updated")) {
      fail(context.file, lineOf(node), "Unsupported HTML element <span>");
    }
    return undefined;
  }

  if (name === "div") {
    assertAttributes(node, ["class", "className"], context);
    if (classNames(node).includes("not-prose")) {
      return renderHero(context, state, node);
    }
    fail(context.file, lineOf(node), "Unsupported HTML element <div>");
  }

  if (name === "script") {
    assertAttributes(node, ["type", "dangerouslySetInnerHTML"], context);
    const type = stringAttribute(node, "type", context);
    if (type !== "application/ld+json") {
      fail(
        context.file,
        lineOf(node),
        "Only JSON-LD <script> elements can be ignored",
      );
    }
    // The guide emits JSON-LD for crawlers; it has no place in the book.
    return undefined;
  }

  fail(context.file, lineOf(node), `Unsupported HTML element <${name}>`);
}

/**
 * The homepage hero is wrapped in a not-prose div and mixes inline and block
 * children, so walk it explicitly and keep only the lede and the key anatomy.
 */
function renderHero(
  context: RenderContext,
  state: State,
  node: JsxElement,
): ElementContent[] {
  const result: ElementContent[] = [];
  for (const child of node.children) {
    result.push(...renderHeroNode(context, state, child));
  }
  return result;
}

function renderHeroNode(
  context: RenderContext,
  state: State,
  node: JsxElement["children"][number],
): ElementContent[] {
  if (node.type === "text") {
    if (node.value.trim() === "") {
      return [];
    }
    fail(context.file, lineOf(node), "Unexpected text in the homepage hero");
  }

  if (node.type === "paragraph") {
    const result: ElementContent[] = [];
    for (const child of node.children) {
      result.push(...renderHeroNode(context, state, child));
    }
    return result;
  }

  if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
    return renderHeroElement(context, state, node);
  }

  fail(context.file, lineOf(node), `Unexpected ${node.type} in the homepage hero`);
}

function renderHeroElement(
  context: RenderContext,
  state: State,
  node: JsxElement,
): ElementContent[] {
  const name = node.name;
  const classes = classNames(node);

  if (name === "span" && classes.includes("akg-updated")) {
    return [];
  }
  if (name === "h1" && classes.includes("akg-hero-title")) {
    context.cover.title = plainText(node);
    return [];
  }
  if (name === "div" && classes.includes("akg-hero-lede")) {
    context.cover.subtitle = plainText(node);
    return [];
  }
  if (name === "div" && classes.includes("akg-hero-sub")) {
    const children: ElementContent[] = [];
    for (const child of node.children) {
      if (child.type === "paragraph") {
        children.push(...state.all(child));
      } else if (child.type === "text") {
        if (child.value.trim() !== "") {
          children.push(text(child.value));
        }
      } else {
        fail(
          context.file,
          lineOf(child),
          "Unexpected content inside the hero subtitle",
        );
      }
    }
    return [
      element("div", { className: ["lede"] }, [
        element("p", {}, children),
      ]),
    ];
  }
  if (name === "KeyAnatomy") {
    return [renderKeyAnatomy(context.keyAnatomy)];
  }

  fail(
    context.file,
    lineOf(node),
    `Unsupported element <${name}> in the homepage hero`,
  );
}

function renderKeyAnatomy(segments: KeySegment[]): Element {
  return element(
    "div",
    { className: ["key-anatomy"] },
    segments.map((segment) =>
      element(
        "div",
        {
          className: ["seg"],
          "data-segment": segment.id,
          "data-text": segment.text,
          "data-label": segment.label,
        },
        [element("p", {}, [text(segment.description)])],
      ),
    ),
  );
}

function renderFaq(context: RenderContext, node: JsxElement): Element {
  assertAttributes(node, ["items"], context);
  const items = valueAttribute(node, "items", context);
  if (!Array.isArray(items)) {
    fail(context.file, lineOf(node), "<FAQ> needs an items array");
  }

  const rows = items.map((item): ElementContent[] => {
    if (!isRecord(item)) {
      fail(context.file, lineOf(node), "<FAQ> items must be objects");
    }
    const q = item.q;
    const a = item.a;
    if (typeof q !== "string" || typeof a !== "string") {
      fail(
        context.file,
        lineOf(node),
        "<FAQ> items need string q and a properties",
      );
    }
    return [
      element("div", { className: ["faq-question"] }, [
        element("p", {}, [text(q)]),
      ]),
      element("div", { className: ["faq-answer"] }, [
        element("p", {}, [text(a)]),
      ]),
    ];
  });

  return element("div", { className: ["faq"] }, rows.flat());
}

function renderHowTo(context: RenderContext, node: JsxElement): Element {
  assertAttributes(
    node,
    ["name", "description", "steps", "totalTime"],
    context,
  );

  const name = stringAttribute(node, "name", context, true);
  if (name === undefined) {
    fail(context.file, lineOf(node), "<HowTo> needs a name");
  }
  const description = stringAttribute(node, "description", context);
  const steps = valueAttribute(node, "steps", context);
  if (!Array.isArray(steps)) {
    fail(context.file, lineOf(node), "<HowTo> needs a steps array");
  }

  const items = steps.map((step): Element => {
    if (!isRecord(step)) {
      fail(context.file, lineOf(node), "<HowTo> steps must be objects");
    }
    const stepName = step.name;
    const stepText = step.text;
    const url = step.url;
    if (typeof stepName !== "string" || typeof stepText !== "string") {
      fail(
        context.file,
        lineOf(node),
        "<HowTo> steps need string name and text properties",
      );
    }
    if (url !== undefined && typeof url !== "string") {
      fail(context.file, lineOf(node), "<HowTo> step url must be a string");
    }

    const cleanName = stepName.trim();
    let label: ElementContent = element("strong", {}, [text(cleanName)]);
    if (typeof url === "string") {
      const link = rewriteHowToUrl(url, context, lineOf(node));
      label = element("strong", {}, [
        element("a", { href: link.href, className: [link.className] }, [
          text(cleanName),
        ]),
      ]);
    }

    return element("li", {}, [label, text(" "), text(stepText.trim())]);
  });

  const children: ElementContent[] = [
    element("div", { className: ["howto-title"] }, [
      element("p", {}, [text(name)]),
    ]),
  ];
  if (description !== undefined) {
    children.push(
      element("div", { className: ["howto-description"] }, [
        element("p", {}, [text(description)]),
      ]),
    );
  }
  children.push(element("ol", {}, items));

  return element("div", { className: ["howto"] }, children);
}

function rewriteHowToUrl(
  raw: string,
  context: RenderContext,
  line: number,
): RewrittenLink {
  let candidate = raw;
  try {
    const url = new URL(raw);
    if (
      (url.hostname === "apikeys.guide" || url.hostname === "www.apikeys.guide") &&
      url.pathname.startsWith("/docs/")
    ) {
      candidate = `${url.pathname}${url.hash}`;
    }
  } catch {
    // Not an absolute URL; rewriteLink will accept or reject it.
  }

  const rewritten = rewriteLink(candidate, {
    articleId: context.articleId,
    file: context.file,
    line,
  });
  if (rewritten.internal && rewritten.target) {
    context.links.push({
      target: rewritten.target,
      file: context.file,
      line,
    });
  }
  return rewritten;
}

function renderYouTube(context: RenderContext, node: JsxElement): Element {
  assertAttributes(node, ["id", "title"], context);
  const id = stringAttribute(node, "id", context, true);
  const title = stringAttribute(node, "title", context) ?? "YouTube video";

  return element("div", { className: ["video"] }, [
    element("p", {}, [
      element(
        "a",
        {
          className: ["external"],
          href: `https://www.youtube.com/watch?v=${id}`,
        },
        [text(title)],
      ),
    ]),
  ]);
}

function plainText(node: JsxElement): string {
  return toString(node).replace(/\s+/g, " ").trim();
}

function assertAttributes(
  node: JsxElement,
  allowed: readonly string[],
  context: RenderContext,
): void {
  for (const attribute of node.attributes) {
    if (attribute.type === "mdxJsxExpressionAttribute") {
      fail(context.file, lineOf(node), "Spread attributes are not supported");
    }
    if (!allowed.includes(attribute.name)) {
      fail(
        context.file,
        lineOf(node),
        `Unknown attribute "${attribute.name}" on <${node.name}>`,
      );
    }
  }
}

function classNames(node: JsxElement): string[] {
  const attribute = node.attributes.find(
    (item): item is MdxJsxAttribute =>
      item.type === "mdxJsxAttribute" &&
      (item.name === "class" || item.name === "className"),
  );
  if (!attribute || typeof attribute.value !== "string") {
    return [];
  }
  return attribute.value.split(/\s+/).filter(Boolean);
}

function stringAttribute(
  node: JsxElement,
  name: string,
  context: RenderContext,
  required = false,
): string | undefined {
  const value = valueAttribute(node, name, context);
  if (value === undefined) {
    if (required) {
      fail(context.file, lineOf(node), `<${node.name}> needs a "${name}" prop`);
    }
    return undefined;
  }
  if (typeof value !== "string") {
    fail(
      context.file,
      lineOf(node),
      `The "${name}" prop on <${node.name}> must be a string`,
    );
  }
  return value;
}

function valueAttribute(
  node: JsxElement,
  name: string,
  context: RenderContext,
): unknown {
  const attribute = node.attributes.find(
    (item): item is MdxJsxAttribute =>
      item.type === "mdxJsxAttribute" && item.name === name,
  );
  if (!attribute) {
    return undefined;
  }

  const value = attribute.value;
  if (typeof value === "string") {
    return value;
  }
  if (value === null || value === undefined) {
    return true;
  }

  const program = value.data?.estree;
  if (!program) {
    fail(
      context.file,
      lineOf(node),
      `Could not read the "${name}" prop on <${node.name}>`,
    );
  }
  return evaluateProgram(program, context, lineOf(node), name);
}

/** Evaluate the literal subset of ESTree that MDX puts in prop expressions. */
function evaluateProgram(
  program: Program,
  context: RenderContext,
  line: number,
  name: string,
): unknown {
  const statement = program.body[0];
  if (
    program.body.length !== 1 ||
    statement.type !== "ExpressionStatement"
  ) {
    fail(
      context.file,
      line,
      `The "${name}" prop must be a literal value`,
    );
  }
  return evaluateExpression(statement.expression, context, line, name);
}

function evaluateExpression(
  node: Expression,
  context: RenderContext,
  line: number,
  name: string,
): unknown {
  switch (node.type) {
    case "Literal":
      return node.value;
    case "TemplateLiteral":
      if (node.expressions.length > 0) {
        fail(context.file, line, `The "${name}" prop must be a literal value`);
      }
      return node.quasis
        .map((quasi) => quasi.value.cooked ?? quasi.value.raw)
        .join("");
    case "ArrayExpression":
      return node.elements.map((item) => {
        if (item === null || item.type === "SpreadElement") {
          fail(context.file, line, `The "${name}" prop has an unsupported array item`);
        }
        return evaluateExpression(item, context, line, name);
      });
    case "ObjectExpression":
      return evaluateObject(node, context, line, name);
    case "UnaryExpression":
      if (
        node.operator === "-" &&
        node.argument.type === "Literal" &&
        typeof node.argument.value === "number"
      ) {
        return -node.argument.value;
      }
      fail(context.file, line, `The "${name}" prop must be a literal value`);
    default:
      fail(context.file, line, `The "${name}" prop must be a literal value`);
  }
}

function evaluateObject(
  node: ObjectExpression,
  context: RenderContext,
  line: number,
  name: string,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const property of node.properties) {
    if (property.type !== "Property" || property.computed || property.kind !== "init") {
      fail(context.file, line, `The "${name}" prop has an unsupported object entry`);
    }

    let key: string;
    if (property.key.type === "Identifier") {
      key = property.key.name;
    } else if (property.key.type === "Literal" && typeof property.key.value === "string") {
      key = property.key.value;
    } else {
      fail(context.file, line, `The "${name}" prop has an unsupported object key`);
    }

    result[key] = evaluateExpression(
      property.value as Expression,
      context,
      line,
      name,
    );
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

export function lineOf(node: { position?: Position | undefined }): number {
  return node.position?.start.line ?? 1;
}
