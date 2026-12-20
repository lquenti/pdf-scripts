# craftinginterpreters-pdf

Builds a printable PDF book from the `craftinginterpreters` source. The book is
read at build time; only the converter lives here.

## Requirements

- Node.js 24
- Pandoc
- TeX Live with LuaLaTeX and `latexmk`, plus the fonts and packages used by the template
- The DejaVu and Noto Color Emoji fonts, for characters missing in Latin Modern

## First-time setup

```sh
git submodule update --init craftinginterpreters
npm ci
```

The submodule `craftinginterpreters/` in this folder is the default source. Never edit it. In a
copy of this folder without it, use `--source` (see below).

## Build

```sh
npm run build
```

The PDF is written to `dist/craftinginterpreters.pdf`. Intermediate HTML, TeX, and log
files stay in `dist/build/`.

To build from somewhere else, pass the directory that contains the source:

```sh
npm run build -- --source /path/to/craftinginterpreters
```

`npm run html` only writes `dist/book.html` and is useful for debugging the
HTML step.

## Pipeline

1. The Markdown pages and the code snippets they ask for become one HTML book.
2. Pandoc converts it to LaTeX with `latex/book.tex` and `latex/print.lua`.
3. `latexmk` runs LuaLaTeX to produce the PDF.

The Markdown only names its snippets. The code itself is in the source's Java
and C files, where comments mark which lines a snippet adds and removes.
`src/snippets.ts` follows the rules of the source's own build tool for this,
including the labels that say where a snippet goes.

## Differences from the website

- Asides are footnotes. Marks in the code work the same way.
- New code is black, the code around it is grey. Keywords are bold and comments italic.
- Drawings are unchanged and all have the same scale. Their alternative texts are not printed.
- An aside that nothing refers to is attached to the text before it, and a mark
  without an aside is left out. Both print a warning.

## Where to change what

- `src/toc.ts`, `src/pages.ts`: page order, titles, and `^code` lines.
- `src/snippets.ts`: cutting the snippets out of the Java and C files.
- `src/highlight.ts`: keywords and comments in code.
- `src/render.ts`, `src/typography.ts`, `src/links.ts`, `src/images.ts`:
  HTML rendering of the pages.
- `latex/book.tex`: page layout and the LaTeX preamble.
- `latex/print.lua`: Pandoc filter for headings, footnotes, tables, links, code, drawings and page breaks.
- `latex/metadata.yaml`: source, copyright and licence shown in the PDF; the revision is added at build time.
- `src/build.ts`: build steps, tool checks, and output paths.
- `src/book-output.ts`: shared `--source` parsing and HTML writing.

## Output and licence

`dist/` is ignored by git. Never commit generated PDFs, HTML, or page images,
and do not upload them.

The text and drawings are licensed under CC BY-NC-ND 4.0, the code and
Appendix I under the MIT licence. CC BY-NC-ND does not allow sharing adapted
versions, so the PDF is for private use only.
