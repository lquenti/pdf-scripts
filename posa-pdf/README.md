# posa-pdf

Builds a printable PDF book from *The Performance of Open Source Applications*
in the `aosabook` source. The book is read at build time; only the converter lives
here.

`500-lines-pdf` does the same for another book of the series. The two share no code
on purpose, so a fix in one may be needed in the other too.

## Requirements

- Node.js 24
- Pandoc
- TeX Live with LuaLaTeX and `latexmk`, plus the fonts and packages used by the template
- The DejaVu fonts, for characters missing in Latin Modern

## First-time setup

```sh
git submodule update --init aosabook
npm ci
```

The submodule `aosabook/` in this folder is the default source. Never edit it. In a
copy of this folder without it, use `--source` (see below). The source contains
more books and is large, so only the latest revision is fetched.

## Build

```sh
npm run build
```

The PDF is written to `dist/posa.pdf`. Intermediate HTML, TeX, and log
files stay in `dist/build/`.

To build from somewhere else, pass the directory that contains the source:

```sh
npm run build -- --source /path/to/aosabook
```

`npm run html` only writes `dist/book.html` and is useful for debugging the
HTML step.

## Pipeline

1. The finished web pages in `docs/en/posa/` become one HTML book.
   `docs/en/index.html` gives the order of the chapters.
2. Pandoc converts it to LaTeX with `latex/book.tex` and `latex/print.lua`.
3. `latexmk` runs LuaLaTeX to produce the PDF.

## Differences from the website

- Chapters and sections get numbers; smaller headings stay as they are. Figure and
  table numbers are those of the source.
- Captions of tables are always below the table.
- In code, keywords are bold and comments are italic. All other colours are dropped.
  Background colours in the text become bold and italics.
- Images are unchanged and as large as on the website, but never wider than the
  text. The alternative texts are not printed.
- A link to a missing anchor goes to the section with the same title. If there is
  none, only the text is printed. Both print a warning.

## Where to change what

- `src/source.ts`: which book of the source is built.
- `src/pages.ts`: chapter order, titles and authors.
- `src/render.ts`, `src/code.ts`, `src/math.ts`, `src/typography.ts`,
  `src/links.ts`, `src/images.ts`: HTML rendering of the pages.
- `latex/book.tex`: page layout and the LaTeX preamble.
- `latex/print.lua`: Pandoc filter for headings, footnotes, tables, links, code, figures and page breaks.
- `latex/metadata.yaml`: source, copyright and licence shown in the PDF; the revision is added at build time.
- `src/build.ts`: build steps, tool checks, and output paths.
- `src/book-output.ts`: shared `--source` parsing and HTML writing.

## Output and licence

`dist/` is ignored by git. Never commit generated PDFs, HTML, or page images,
and do not upload them. The PDF contains the book's text, so the book's own
licence (CC BY 3.0) applies to it.
