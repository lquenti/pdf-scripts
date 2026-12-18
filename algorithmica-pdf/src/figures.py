#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "cairosvg==2.9.1",
#   "pillow==13.0.0",
#   "pypdf==7.4.1",
# ]
# ///

"""Convert the figures listed in dist/figures.json into print-ready files in dist/figures/."""

import io
import json
import os
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cairosvg
from PIL import Image, ImageChops
from pypdf import PdfReader, PdfWriter
from pypdf.generic import RectangleObject

DIST = Path(__file__).resolve().parents[1] / "dist"
MANIFEST = DIST / "figures.json"
FIGURES = DIST / "figures"

# Source extension -> extension LaTeX needs.
TARGETS = {
    ".svg": ".pdf",
    ".webp": ".png",
    ".gif": ".png",
    ".ppm": ".png",
    ".png": ".png",
    ".jpg": ".jpg",
    ".jpeg": ".jpeg",
}
RASTERS = {".webp", ".gif", ".ppm"}


def convert_svg(source: Path, target: Path) -> None:
    """Convert to a vector PDF without the empty border around the drawing."""
    page = PdfReader(io.BytesIO(cairosvg.svg2pdf(url=str(source)))).pages[0]
    png = cairosvg.svg2png(url=str(source), background_color="white")
    with Image.open(io.BytesIO(png)) as image:
        pixels = image.convert("RGB")
    box = ImageChops.difference(pixels, Image.new("RGB", pixels.size, "white")).getbbox()
    if box is None:
        raise ValueError("image is empty")
    width, height = float(page.mediabox.width), float(page.mediabox.height)
    x, y, margin = width / pixels.width, height / pixels.height, 2
    crop = RectangleObject((
        max(0, box[0] * x - margin),
        max(0, height - box[3] * y - margin),
        min(width, box[2] * x + margin),
        min(height, height - box[1] * y + margin),
    ))
    page.mediabox = page.cropbox = page.trimbox = page.bleedbox = page.artbox = crop
    writer = PdfWriter()
    writer.add_page(page)
    writer.write(target)


def convert(entry: dict[str, str]) -> str | None:
    source = Path(entry["source"])
    name = entry["name"]
    suffix = source.suffix.lower()
    target = TARGETS.get(suffix)

    try:
        if target is None:
            return f"unsupported source type {suffix or '(none)'}"
        if not name.endswith(target):
            return f"name {name} does not end in {target}"
        if not source.is_file():
            return "source file not found"
        if target == ".pdf":
            convert_svg(source, FIGURES / name)
        elif suffix in RASTERS:
            with Image.open(source) as image:
                image.save(FIGURES / name, "PNG")
        else:
            shutil.copyfile(source, FIGURES / name)
    except Exception as error:
        return f"{type(error).__name__}: {error}"
    return None


def main() -> int:
    if not MANIFEST.is_file():
        print(f"{MANIFEST} is missing, run `npm run html` first", file=sys.stderr)
        return 1

    entries = json.loads(MANIFEST.read_text())
    if FIGURES.exists():
        shutil.rmtree(FIGURES)
    FIGURES.mkdir(parents=True)

    errors: list[tuple[str, str]] = []
    workers = os.cpu_count() or 1
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for entry, error in zip(entries, pool.map(convert, entries)):
            if error is not None:
                errors.append((entry["source"], error))

    for source, error in errors:
        print(f"{source}: {error}", file=sys.stderr)
    if errors:
        print(f"{len(errors)} of {len(entries)} figures failed", file=sys.stderr)
        return 1

    print(f"Wrote {len(entries)} figures to {FIGURES}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
