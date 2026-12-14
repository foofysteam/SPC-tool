"""CLI entrypoint for SpaceCrafter Python compute workers."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .pdf_ingest import inspect_and_extract_pdf


def _parse_pages(raw: str | None) -> list[int] | None:
    if not raw:
        return None
    pages: list[int] = []
    for part in raw.split(","):
        part = part.strip()
        if part:
            pages.append(int(part))
    return pages or None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="spc-compute")
    sub = parser.add_subparsers(dest="command", required=True)

    pdf_cmd = sub.add_parser("pdf-ingest", help="Extract thumbnails, colors, fonts & text from PDF")
    pdf_cmd.add_argument("--input", required=True, help="Path to PDF file (or '-' for stdin)")
    pdf_cmd.add_argument("--pages", default=None, help="Comma-separated 1-based page numbers")
    pdf_cmd.add_argument("--max-pages", type=int, default=12)

    args = parser.parse_args(argv)
    if args.command == "pdf-ingest":
        if args.input == "-":
            pdf_bytes = sys.stdin.buffer.read()
        else:
            pdf_bytes = Path(args.input).read_bytes()
        result = inspect_and_extract_pdf(
            pdf_bytes,
            selected_pages=_parse_pages(args.pages),
            max_preview_pages=args.max_pages,
        )
        sys.stdout.write(json.dumps(result))
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
