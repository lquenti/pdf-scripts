export interface Formula {
  tex: string;
  display: boolean;
}

/** Read a formula in TeX, or return undefined if the text is something else. */
export function parseFormula(value: string): Formula | undefined {
  const match = /^\s*(?:\\\((.*)\\\)|\\\[(.*)\\\]|\$(.+)\$)\s*$/s.exec(value);
  if (!match) return undefined;
  const display = match[2] !== undefined;
  // An empty line would end the formula.
  let tex = (match[1] ?? match[2] ?? match[3]).replaceAll(/\s+/g, " ").trim();
  if (display && tex.includes("\\\\") && !tex.includes("\\begin")) {
    tex = `\\begin{gathered}${tex}\\end{gathered}`;
  }
  return { tex, display };
}
