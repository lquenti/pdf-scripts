import type { Diagnostics } from "./error.ts";

export interface PreparedPage {
  text: string;
  /** Maps a normalized 1-based line number to the source line number. */
  lineMap: number[];
  dollarCount: number;
}

interface Fence {
  char: "`" | "~";
  length: number;
}

export function preparePage(
  text: string,
  file: string,
  diagnostics: Diagnostics,
): PreparedPage {
  const withoutComments = stripHtmlComments(text, file, diagnostics);
  return normalizeDisplayMath(withoutComments);
}

/**
 * Blank out HTML comments while keeping every newline, so later positions still
 * point at the original line. A comment that starts inside a fenced code block
 * is code and stays.
 */
export function stripHtmlComments(
  text: string,
  file: string,
  diagnostics: Diagnostics,
): string {
  const output: string[] = [];
  let index = 0;
  let line = 1;
  let atLineStart = true;
  let fence: Fence | undefined;

  while (index < text.length) {
    if (atLineStart) {
      const end = lineEnd(text, index);
      const current = text.slice(index, end);
      if (fence) {
        if (isClosingFence(current, fence)) {
          fence = undefined;
        }
      } else {
        fence = openingFence(current);
      }
    }

    if (!fence && text.startsWith("<!--", index)) {
      const close = text.indexOf("-->", index + 4);
      const startLine = line;
      if (close === -1) {
        diagnostics.error(file, startLine, "Unclosed HTML comment");
        for (let position = index; position < text.length; position += 1) {
          if (text[position] === "\n") {
            output.push("\n");
            line += 1;
          } else {
            output.push(" ");
          }
        }
        break;
      }

      for (let position = index; position < close + 3; position += 1) {
        if (text[position] === "\n") {
          output.push("\n");
          line += 1;
        } else {
          output.push(" ");
        }
      }
      index = close + 3;
      atLineStart = false;
      continue;
    }

    const character = text[index];
    output.push(character);
    if (character === "\n") {
      line += 1;
      atLineStart = true;
    } else {
      atLineStart = false;
    }
    index += 1;
  }

  return output.join("");
}

/**
 * Put every `$$` outside inline code and fenced code on its own line. The site
 * treats a pair of them as a display formula wherever it stands, while
 * remark-math only does so when the delimiters are alone on their lines.
 */
function normalizeDisplayMath(text: string): PreparedPage {
  const lines = text.split("\n");
  const output: string[] = [];
  const lineMap: number[] = [];
  let dollarCount = 0;
  let fence: Fence | undefined;

  const emit = (value: string, sourceLine: number): void => {
    output.push(value);
    lineMap.push(sourceLine);
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const sourceLine = index + 1;

    if (fence) {
      emit(line, sourceLine);
      if (isClosingFence(line, fence)) {
        fence = undefined;
      }
      continue;
    }

    const opened = openingFence(line);
    if (opened) {
      emit(line, sourceLine);
      fence = opened;
      continue;
    }

    const delimiters = displayDelimiters(line);
    dollarCount += delimiters.length;
    if (delimiters.length === 0) {
      emit(line, sourceLine);
      continue;
    }

    const structure = structuralPrefix(line);
    const prefix = structure.continuation;
    const marker = structure.marker;
    let previous = 0;
    let first = true;
    for (const position of delimiters) {
      const before = line.slice(previous, position);
      if (first) {
        if (before.trim() !== "" && before.trim() !== marker.trim()) {
          emit(before, sourceLine);
        } else if (before.trim() !== "" && structure.hasList) {
          emit(before.trimEnd(), sourceLine);
        }
      } else if (before.trim() !== "") {
        emit(prefix + before, sourceLine);
      }
      emit(`${prefix}$$`, sourceLine);
      previous = position + 2;
      first = false;
    }
    const rest = line.slice(previous);
    if (rest.trim() !== "") {
      emit(prefix + rest, sourceLine);
    }
  }

  return { text: output.join("\n"), lineMap, dollarCount };
}

function lineEnd(text: string, start: number): number {
  const end = text.indexOf("\n", start);
  return end === -1 ? text.length : end;
}

function openingFence(line: string): Fence | undefined {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) {
    return undefined;
  }
  const marker = match[2];
  const character = marker[0] as "`" | "~";
  if (character === "`" && match[3].includes("`")) {
    return undefined;
  }
  return { char: character, length: marker.length };
}

function isClosingFence(line: string, fence: Fence): boolean {
  const match = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) {
    return false;
  }
  const marker = match[2];
  return marker[0] === fence.char && marker.length >= fence.length;
}

/** Delimiter offsets of `$$` on one line, ignoring inline code spans. */
function displayDelimiters(line: string): number[] {
  const code = codeSpanRanges(line);
  const positions: number[] = [];
  let index = 0;
  while (index < line.length - 1) {
    if (line.startsWith("$$", index) && !insideAny(code, index)) {
      positions.push(index);
      index += 2;
    } else {
      index += 1;
    }
  }
  return positions;
}

function codeSpanRanges(line: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let index = 0;
  while (index < line.length) {
    if (line[index] !== "`") {
      index += 1;
      continue;
    }

    let length = 1;
    while (line[index + length] === "`") {
      length += 1;
    }

    let search = index + length;
    let closing = -1;
    while (search < line.length) {
      if (line[search] !== "`") {
        search += 1;
        continue;
      }
      let run = 1;
      while (line[search + run] === "`") {
        run += 1;
      }
      if (run === length) {
        closing = search + run;
        break;
      }
      search += run;
    }

    if (closing === -1) {
      index += length;
    } else {
      ranges.push([index, closing]);
      index = closing;
    }
  }
  return ranges;
}

function insideAny(ranges: Array<[number, number]>, position: number): boolean {
  return ranges.some(([start, end]) => position >= start && position < end);
}

function structuralPrefix(line: string): {
  continuation: string;
  marker: string;
  hasList: boolean;
} {
  const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
  let continuation = indent;
  let marker = indent;
  let position = indent.length;

  while (line[position] === ">") {
    const quote = /^>[ \t]?/.exec(line.slice(position))?.[0] ?? ">";
    continuation += quote;
    marker += quote;
    position += quote.length;
  }

  const list = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(line.slice(position));
  if (list) {
    continuation += " ".repeat(list[0].length);
    marker += list[0];
  }

  return { continuation, marker, hasList: list !== null };
}
