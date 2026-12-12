"""PDF brand-book & elevation ingestion using PyMuPDF and optional table extraction."""

from __future__ import annotations

import base64
import logging
import re
from collections import Counter
from io import BytesIO
from typing import Any

import pymupdf

logger = logging.getLogger(__name__)

# Keep in sync with the shared PDF table schema in packages/shared/src/assets.ts.
MAX_TABLES_PER_PAGE = 3
MAX_ROWS_PER_TABLE = 12
MAX_COLUMNS_PER_ROW = 8
MAX_CELL_CHARS = 120

HEX_RE = re.compile(r"#([0-9a-fA-F]{6})\b")
DIM_RE = re.compile(
    r"\b\d+(?:\.\d+)?\s*(?:x|×)\s*\d+(?:\.\d+)?(?:\s*(?:x|×)\s*\d+(?:\.\d+)?)?\s*(?:mm|cm|m|in|ft)\b|\b\d+(?:\.\d+)?\s*(?:mm|cm|m|in|ft)\b",
    re.IGNORECASE,
)


def _rgb_tuple_to_hex(color: tuple[float, ...] | list[float] | None) -> str | None:
    if not color or len(color) < 3:
        return None
    r, g, b = color[0], color[1], color[2]
    if not (0.0 <= r <= 1.0 and 0.0 <= g <= 1.0 and 0.0 <= b <= 1.0):
        return None
    return f"#{round(r * 255):02x}{round(g * 255):02x}{round(b * 255):02x}"


def _bounded_tables(raw_tables: list[list[list[str | None]]]) -> dict[str, Any]:
    tables = []
    truncated = len(raw_tables) > MAX_TABLES_PER_PAGE
    for raw_rows in raw_tables[:MAX_TABLES_PER_PAGE]:
        rows = []
        truncated |= len(raw_rows) > MAX_ROWS_PER_TABLE
        for raw_row in raw_rows[:MAX_ROWS_PER_TABLE]:
            row = []
            truncated |= len(raw_row) > MAX_COLUMNS_PER_ROW
            for value in raw_row[:MAX_COLUMNS_PER_ROW]:
                # Replace NUL and unmapped surrogate code points, which can't be stored in JSONB.
                cell = re.sub(r"[\x00\ud800-\udfff]", "�", value or "")
                cell = " ".join(cell.split())
                if len(cell) > MAX_CELL_CHARS:
                    truncated = True
                    cell = cell[: MAX_CELL_CHARS - 1] + "…"
                row.append(cell or None)
            if row:
                rows.append(row)
        if any(cell is not None for row in rows for cell in row):
            tables.append({"rows": rows})
    return {"status": "complete", "tables": tables, "truncated": truncated}


def _extract_selected_tables(
    pdf_bytes: bytes, page_numbers: list[int]
) -> dict[int, dict[str, Any]]:
    results: dict[int, dict[str, Any]] = {
        number: {"status": "unavailable"} for number in page_numbers
    }
    try:
        # Leave preview-only requests on the PyMuPDF hot path.
        import pdfplumber

        with pdfplumber.open(BytesIO(pdf_bytes), pages=page_numbers) as pdf:
            for page in pdf.pages:
                try:
                    results[page.page_number] = _bounded_tables(page.extract_tables())
                except Exception as exc:
                    logger.warning(
                        "PDF table extraction failed on page %s (%s)",
                        page.page_number,
                        type(exc).__name__,
                    )
                finally:
                    page.close()
    except Exception as exc:
        logger.warning(
            "PDF table extraction could not read selected pages (%s)", type(exc).__name__
        )
    return results


def inspect_and_extract_pdf(
    pdf_bytes: bytes,
    selected_pages: list[int] | None = None,
    max_preview_pages: int = 12,
    thumbnail_max_dim: int = 720,
    extract_embedded_images: bool = True,
) -> dict[str, Any]:
    """
    Opens a PDF from bytes, renders page thumbnails, and extracts text, fonts,
    vector/text color swatches, dimensions, and embedded images. Extracts table
    rows only when the caller supplied an explicit, nonempty page selection.
    """
    if not pdf_bytes:
        raise ValueError("PDF payload is empty")

    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        page_count = doc.page_count
        if page_count == 0:
            raise ValueError("PDF contains zero pages")

        if selected_pages:
            target_pages = sorted({p for p in selected_pages if 1 <= p <= page_count})
            if not target_pages:
                raise ValueError(
                    f"No valid selectedPages in 1..{page_count}: {selected_pages}"
                )
        else:
            target_pages = list(range(1, min(page_count, max_preview_pages) + 1))

        pages_out: list[dict[str, Any]] = []
        global_colors: Counter[str] = Counter()
        global_fonts: set[str] = set()
        global_dims: list[str] = []
        combined_text_parts: list[str] = []

        for page_num in target_pages:
            page = doc.load_page(page_num - 1)
            rect = page.rect
            max_side = max(rect.width, rect.height, 1.0)
            scale = min(2.0, max(0.5, thumbnail_max_dim / max_side))
            pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
            thumb_b64 = base64.b64encode(pix.tobytes("png")).decode("ascii")

            text = page.get_text("text") or ""
            cleaned_text = re.sub(r"\s+", " ", text).strip()
            combined_text_parts.append(f"[Page {page_num}] {text.strip()}")

            # Fonts
            page_fonts: list[str] = []
            for font_info in page.get_fonts():
                raw_name = str(font_info[3] or "")
                clean_name = raw_name.split("+")[-1].strip()
                if clean_name and clean_name not in page_fonts:
                    page_fonts.append(clean_name)
                    global_fonts.add(clean_name)

            # Color swatches from text hex literals + vector drawings
            color_counts: Counter[str] = Counter()
            for m in HEX_RE.findall(text):
                hx = f"#{m.lower()}"
                color_counts[hx] += 2
                global_colors[hx] += 2

            for drawing in page.get_drawings():
                for key in ("fill", "color"):
                    hx = _rgb_tuple_to_hex(drawing.get(key))
                    if hx:
                        color_counts[hx] += 1
                        global_colors[hx] += 1

            # Rank non-trivial swatches first, keeping pure black/white last if others exist
            ordered_colors = [
                c
                for c, _ in color_counts.most_common()
                if c not in ("#ffffff", "#000000")
            ]
            if not ordered_colors:
                ordered_colors = [c for c, _ in color_counts.most_common()]

            for dim_match in DIM_RE.findall(text):
                d = dim_match.strip()
                if d not in global_dims:
                    global_dims.append(d)

            images = page.get_images(full=True)
            embedded_images: list[dict[str, Any]] = []
            if extract_embedded_images:
                seen_xrefs: set[int] = set()
                for img in images[:4]:
                    xref = int(img[0])
                    if xref in seen_xrefs:
                        continue
                    seen_xrefs.add(xref)
                    try:
                        extracted = doc.extract_image(xref)
                        img_bytes = extracted.get("image")
                        ext = extracted.get("ext", "png")
                        if img_bytes and len(img_bytes) <= 2_000_000:
                            embedded_images.append(
                                {
                                    "ext": ext,
                                    "mimeType": f"image/{'jpeg' if ext == 'jpg' else ext}",
                                    "width": int(extracted.get("width", 0)),
                                    "height": int(extracted.get("height", 0)),
                                    "base64": base64.b64encode(img_bytes).decode("ascii"),
                                }
                            )
                    except Exception:
                        continue

            pages_out.append(
                {
                    "pageNumber": page_num,
                    "widthPt": round(float(rect.width), 2),
                    "heightPt": round(float(rect.height), 2),
                    "thumbnailBase64": thumb_b64,
                    "textPreview": cleaned_text[:400],
                    "fullText": text.strip()[:4000],
                    "extractedColorsHex": ordered_colors[:12],
                    "fonts": page_fonts[:12],
                    "imageCount": len(images),
                    "embeddedImages": embedded_images,
                }
            )

        if selected_pages:
            table_results = _extract_selected_tables(pdf_bytes, target_pages)
            for summary in pages_out:
                summary["tableExtraction"] = table_results[summary["pageNumber"]]

        ranked_global_colors = [
            c
            for c, _ in global_colors.most_common()
            if c not in ("#ffffff", "#000000")
        ]
        if not ranked_global_colors:
            ranked_global_colors = [c for c, _ in global_colors.most_common()]

        return {
            "workerEngine": f"pymupdf-{pymupdf.__version__}",
            "pageCount": page_count,
            "selectedPages": target_pages,
            "pages": pages_out,
            "summary": {
                "colorsHex": ranked_global_colors[:16],
                "fonts": sorted(global_fonts)[:20],
                "dimensionsMentioned": global_dims[:20],
                "combinedText": "\n\n".join(combined_text_parts)[:12000],
            },
        }
    finally:
        doc.close()
