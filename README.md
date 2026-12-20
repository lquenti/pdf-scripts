# My PDF converter list

I like to read stuff on my reMarkable, thus this converts ebooks into latex-looking pdfs

| Folder | Book |
|---|---|
| `algorithmica-pdf` | [Algorithmica](https://github.com/algorithmica-org/algorithmica) |
| `aosa-v1-pdf`, `aosa-v2-pdf` | [The Architecture of Open Source Applications](https://aosabook.org/en/index.html), volumes 1 and 2 |
| `posa-pdf` | [The Performance of Open Source Applications](https://aosabook.org/en/index.html) |
| `500-lines-pdf` | [500 Lines or Less](https://aosabook.org/en/index.html) |
| `apikeys-guide-pdf` | [apikeys.guide](https://github.com/zuplo/apikeys.guide) |
| `craftinginterpreters-pdf` | [Crafting Interpreters](https://github.com/munificent/craftinginterpreters) |

## Build

Needs Node.js 24, Pandoc and TeX Live with LuaLaTeX; see each folder's README for details.

```sh
./build-all.sh
```

This downloads missing sources and writes each PDF to the `dist/` folder of its
converter. To build one book, follow the README in its folder.

## No book content here

This repo only contains the converters. The books belong to their authors, so
please don't commit or publish the PDFs.

## PRIVATE USE ONLY, DO NOT REDISTRIBUTE THE PDFS
