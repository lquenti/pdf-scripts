import { fail } from "./error.ts";

export interface LinkContext {
  articleId: string;
  file: string;
  line: number;
}

export interface RewrittenLink {
  href: string;
  className: "xref" | "external";
  internal: boolean;
  target?: string;
}

/**
 * Rewrite a guide URL for the book. Internal links point at the article or
 * heading id; external links keep their URL but lose tracking parameters.
 */
export function rewriteLink(raw: string, context: LinkContext): RewrittenLink {
  const { articleId, file, line } = context;

  if (raw.startsWith("#")) {
    const fragment = raw.slice(1);
    if (!fragment) {
      fail(file, line, "Empty fragment link");
    }
    const target = `${articleId}--${fragment}`;
    return { href: `#${target}`, className: "xref", internal: true, target };
  }

  if (raw === "/") {
    const target = "introduction-what-are-api-keys";
    return { href: `#${target}`, className: "xref", internal: true, target };
  }

  if (raw.startsWith("/docs/")) {
    const hashIndex = raw.indexOf("#");
    const pathname = hashIndex === -1 ? raw : raw.slice(0, hashIndex);
    const fragment = hashIndex === -1 ? "" : raw.slice(hashIndex + 1);
    const parts = pathname.slice("/docs/".length).split("/").filter(Boolean);

    if (parts.length !== 2) {
      fail(file, line, `Unsupported internal link "${raw}"`);
    }

    const article = parts.join("-");
    const target = fragment ? `${article}--${fragment}` : article;
    return { href: `#${target}`, className: "xref", internal: true, target };
  }

  if (/^https?:\/\//i.test(raw)) {
    return {
      href: stripTrackingParams(raw, context),
      className: "external",
      internal: false,
    };
  }

  fail(file, line, `Unsupported link target "${raw}"`);
}

function stripTrackingParams(raw: string, context: LinkContext): string {
  if (!raw.includes("?")) {
    return raw;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail(context.file, context.line, `Invalid URL "${raw}"`);
  }

  for (const key of [...url.searchParams.keys()]) {
    const name = key.toLowerCase();
    if (name === "ref" || name.startsWith("utm_")) {
      url.searchParams.delete(key);
    }
  }

  if ([...url.searchParams.keys()].length === 0) {
    // Drop the query string without otherwise rewriting the URL.
    const hashIndex = raw.indexOf("#");
    const beforeHash = hashIndex === -1 ? raw : raw.slice(0, hashIndex);
    const hash = hashIndex === -1 ? "" : raw.slice(hashIndex);
    const queryIndex = beforeHash.indexOf("?");
    return beforeHash.slice(0, queryIndex) + hash;
  }

  url.search = url.searchParams.toString();
  return url.toString();
}
