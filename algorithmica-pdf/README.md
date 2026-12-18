# algorithmica-pdf

Builds a printable PDF book from the `algorithmica` source. The source is read
at build time; only the converter lives here. Drafts and the website's front
page are left out.

## Requirements

- Node.js 24
- uv, to convert the figures
- Pandoc
- TeX Live with LuaLaTeX and `latexmk`, plus the fonts and packages used by the template

## First-time setup

```sh
git submodule update --init algorithmica
npm ci
```

The submodule `algorithmica/` in this folder is the default source. Never edit it. In a
copy of this folder without it, use `--source` (see below).

## Build

```sh
npm run build
```

The PDF is written to `dist/algorithmica.pdf`. Intermediate HTML, TeX, and log
files stay in `dist/build/`.

To build from somewhere else, pass the directory that contains the source:

```sh
npm run build -- --source /path/to/algorithmica
```

`npm run html` only writes `dist/book.html` and is useful for debugging the
HTML step.

## Pipeline

1. The source's navigation and Markdown pages become one HTML book, with a
   list of the figures it uses in `dist/figures.json`.
2. `src/figures.py` converts those figures to print-ready files in `dist/figures/`.
3. Pandoc converts the HTML to LaTeX with `latex/book.tex` and `latex/print.lua`.
4. `latexmk` runs LuaLaTeX to produce the PDF.

## Where to change what

- `src/pages.ts`: navigation, chapter order, and what counts as a draft.
- `src/render.ts`, `src/preprocess.ts`, `src/html.ts`, `src/links.ts`,
  `src/frontmatter.ts`: parsing and HTML rendering of the pages.
- `src/figures.ts`: which images a page uses. `src/figures.py` converts them.
- `latex/book.tex`: page layout and the LaTeX preamble.
- `latex/print.lua`: Pandoc filter for tables, links, code, figures and page breaks.
- `latex/metadata.yaml`: source, copyright and usage note shown in the PDF; the revision is added at build time.
- `src/build.ts`: build steps, tool checks, and output paths.
- `src/book-output.ts`: shared `--source` parsing and HTML writing.

## Output and licence

`dist/` is ignored by git. Never commit generated PDFs, HTML, or page images,
and do not upload them.

Links to pages outside the book become plain text, with a warning.

The source states no licence for its text and images, so the PDF is for private
use only. Do not share or publish it.
