# apikeys-guide-pdf

Builds a printable PDF book from the `apikeys.guide` source. The guide is read
at build time; only the converter lives here.

## Requirements

- Node.js 24
- Pandoc
- TeX Live with LuaLaTeX and `latexmk`, plus the fonts and packages used by the template

## First-time setup

```sh
git submodule update --init apikeys.guide
npm ci
```

The submodule `apikeys.guide/` in this folder is the default source. Never edit it. In a
copy of this folder without it, use `--guide` (see below).

## Build

```sh
npm run build
```

The PDF is written to `dist/apikeys-guide.pdf`. Intermediate HTML, TeX, and log
files stay in `dist/build/`.

To build from somewhere else, pass the directory that contains the guide:

```sh
npm run build -- --guide /path/to/apikeys.guide
```

`npm run html` only writes `dist/book.html` and is useful for debugging the
HTML step.

## Pipeline

1. The guide's navigation and MDX pages become one HTML book.
2. Pandoc converts it to LaTeX with `latex/book.tex` and `latex/print.lua`.
3. `latexmk` runs LuaLaTeX to produce the PDF.

## Where to change what

- `src/content.ts`, `src/components.ts`, `src/key-anatomy.ts`, `src/links.ts`:
  parsing and HTML rendering of the guide.
- `latex/book.tex`: page layout and the LaTeX preamble.
- `latex/print.lua`: Pandoc filter for tables, links, code and page breaks.
- `latex/metadata.yaml`: source and licence shown in the PDF; the revision is added at build time.
- `src/build.ts`: build steps, tool checks, and output paths.
- `src/book-output.ts`: shared `--guide` parsing and HTML writing.

## Output and licence

`dist/` is ignored by git. Never commit generated PDFs, HTML, or page images,
and do not upload them. The PDF contains the guide's text, so the guide's own
licence (CC BY-SA 4.0) applies to it.
