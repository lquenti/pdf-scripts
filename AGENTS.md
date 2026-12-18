# pdf-scripts

Scripts that turn online sources into well-formatted, printable PDFs.

## Never store third-party content

Some sources have no license, so this repo contains only our own tooling.

- Never commit generated output (PDF, HTML, page images) or anything copied from a source: text, images, code samples.
- Read all content from the source at build time, including small things like titles and captions.
- Use invented text in tests, examples and docs.
- Never upload or publish output. It stays in the gitignored `dist/` folder.
- Check every diff for copied content before committing.

## Layout

- `<source>-pdf/`: the self-contained converter for one source, with its own dependencies, README and `dist/`.
- `<source>-pdf/<source>/`: the source as a git submodule inside its converter. Read-only, never edit it.

Work inside one converter folder at a time.

## No shared code

Every converter must keep working when its folder is copied out of this repo.

- Never share code, templates, configuration or dependencies between converters, and add no root-level tooling or workspaces. The only exception is `build-all.sh`, which just runs `npm run build` in every `*-pdf` folder, so each converter must provide that script.
- If two converters need the same thing, copy it. Duplication is intended here, so don't refactor it away.
- Never reference files outside the converter folder. The default source is the submodule inside it, and an option must be able to override that path.
- Each converter has its own `.gitignore` that covers all its output.

## Converters

- By default, generate one HTML book and convert it with Pandoc and LuaLaTeX. If a source needs something else, say why in the converter's README.
- Use a real parser for the source format, not regular expressions.
- Fail with file and line on anything unknown. Never drop content silently.
- Accept a path to the source, so it also works without a submodule.
- Pin dependencies and commit the lockfile.

## Print quality

The result should look like a plain, classic LaTeX book: black on white, fairly narrow margins, monospace code, no branding and no imitation of the source website.

How the PDF looks matters as much as whether it builds. After any change to layout or styling, render the PDF and look at the pages. Check for:

- headings stranded at the bottom of a page
- code or tables running off the page
- badly split tables, code blocks and callouts
- missing page numbers in the contents and cross-references
- poor legibility in greyscale

## Git

- Make small commits, one logical change each.
- Start commits that belong to one book with its name in brackets, e.g. `[apikeys-guide] Fix table widths`. The name is the converter folder without `-pdf`. Repo-wide changes get no prefix.
- Write a subject line only: no description, no `Co-Authored-By`.
- Never push.
