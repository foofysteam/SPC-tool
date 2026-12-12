"""PDFium previews and text for brand books, with optional selected-page tables."""

from __future__ import annotations

import base64
import ctypes
import logging
import math
import re
from collections import Counter
from contextlib import closing
from io import BytesIO
from threading import Lock
from typing import Any

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_raw

logger = logging.getLogger(__name__)

# PDFium does not support concurrent calls, even on different documents.
_PDFIUM_LOCK = Lock()
MAX_EMBEDDED_IMAGE_PIXELS = 12_000_000
MAX_EMBEDDED_IMAGE_BYTES = 2_000_000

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


def _encoded_png(bitmap: pdfium.PdfBitmap) -> BytesIO:
    buf = BytesIO()
    with bitmap.to_pil() as image:
        image.save(buf, format="PNG")
    return buf


def _vector_swatches(obj: pdfium.PdfObject) -> list[str]:
    fill = ctypes.c_int()
    stroke = pdfium_raw.FPDF_BOOL()
    if not pdfium_raw.FPDFPath_GetDrawMode(obj, ctypes.byref(fill), ctypes.byref(stroke)):
        return []
    colors = []
    channels = [ctypes.c_uint() for _ in range(4)]
    for enabled, get_color in (
        (fill.value != pdfium_raw.FPDF_FILLMODE_NONE, pdfium_raw.FPDFPageObj_GetFillColor),
        (stroke.value, pdfium_raw.FPDFPageObj_GetStrokeColor),
    ):
        if enabled and get_color(obj, *(ctypes.byref(c) for c in channels)) and channels[3].value:
            colors.append("#" + "".join(f"{c.value:02x}" for c in channels[:3]))
    return colors


def _extract_image(obj: pdfium.PdfImage) -> dict[str, Any] | None:
    try:
        width, height = obj.get_px_size()
        if not (width and height) or width * height > MAX_EMBEDDED_IMAGE_PIXELS:
            return None
        with closing(obj.get_bitmap()) as bitmap:
            buf = _encoded_png(bitmap)
            if buf.tell() > MAX_EMBEDDED_IMAGE_BYTES:
                return None
            return {
                "ext": "png",
                "mimeType": "image/png",
                "width": bitmap.width,
                "height": bitmap.height,
                "base64": base64.b64encode(buf.getbuffer()).decode("ascii"),
            }
    except (OSError, RuntimeError, ValueError):
        # An unsupported embedded image should not discard the page preview.
        return None


def _inspect_page(
    page: pdfium.PdfPage, thumbnail_max_dim: int, extract_embedded_images: bool
) -> tuple[dict[str, Any], str, Counter[str], list[str]]:
    width, height = page.get_size()
    if not all(math.isfinite(side) and side > 0 for side in (width, height)):
        raise ValueError("Invalid PDF page dimensions")
    scale = min(2, math.nextafter(thumbnail_max_dim / max(width, height), 0.0))
    with closing(page.render(scale=scale)) as bitmap:
        thumbnail = base64.b64encode(_encoded_png(bitmap).getbuffer()).decode("ascii")
    with closing(page.get_textpage()) as text_page:
        text = text_page.get_text_bounded(errors="replace").replace("\r\n", "\n").replace("\x00", "�").strip()

    fonts: list[str] = []
    colors: Counter[str] = Counter()
    for match in HEX_RE.findall(text):
        colors[f"#{match.lower()}"] += 2
    image_count = 0
    images: list[dict[str, Any]] = []
    for obj in page.get_objects(filter=[
        pdfium_raw.FPDF_PAGEOBJ_TEXT, pdfium_raw.FPDF_PAGEOBJ_PATH, pdfium_raw.FPDF_PAGEOBJ_IMAGE,
    ]):
        if isinstance(obj, pdfium.PdfTextObj):
            try:
                with closing(obj.get_font()) as font:
                    name = font.get_base_name().split("+")[-1].strip()
                if name and name not in fonts:
                    fonts.append(name)
            except pdfium.PdfiumError:
                continue
        elif isinstance(obj, pdfium.PdfImage):
            image_count += 1
            if extract_embedded_images and image_count <= 4:
                image = _extract_image(obj)
                if image and image not in images:
                    images.append(image)
        else:
            colors.update(_vector_swatches(obj))

    return {
        "widthPt": round(width, 2),
        "heightPt": round(height, 2),
        "thumbnailBase64": thumbnail,
        "textPreview": " ".join(text.split())[:400],
        "fullText": text[:4000],
        "extractedColorsHex": _rank_swatches(colors, 12),
        "fonts": fonts[:12],
        "imageCount": image_count,
        "embeddedImages": images,
    }, text, colors, fonts


def _rank_swatches(colors: Counter[str], limit: int) -> list[str]:
    ranked = [color for color, _ in colors.most_common()]
    non_neutral = [color for color in ranked if color not in ("#ffffff", "#000000")]
    return (non_neutral or ranked)[:limit]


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
        # Leave preview-only requests on the PDFium path.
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

    with _PDFIUM_LOCK, pdfium.PdfDocument(pdf_bytes) as doc:
        page_count = len(doc)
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
            with closing(doc[page_num - 1]) as page:
                details, text, colors, fonts = _inspect_page(
                    page, thumbnail_max_dim, extract_embedded_images
                )
            pages_out.append({"pageNumber": page_num, **details})
            global_colors.update(colors)
            global_fonts.update(fonts)
            combined_text_parts.append(f"[Page {page_num}] {text}")
            for dim_match in DIM_RE.findall(text):
                d = dim_match.strip()
                if d not in global_dims:
                    global_dims.append(d)

    if selected_pages:
        table_results = _extract_selected_tables(pdf_bytes, target_pages)
        for summary in pages_out:
            summary["tableExtraction"] = table_results[summary["pageNumber"]]

    return {
        "workerEngine": f"pypdfium2-{pdfium.PYPDFIUM_INFO}",
        "pageCount": page_count,
        "selectedPages": target_pages,
        "pages": pages_out,
        "summary": {
            "colorsHex": _rank_swatches(global_colors, 16),
            "fonts": sorted(global_fonts)[:20],
            "dimensionsMentioned": global_dims[:20],
            "combinedText": "\n\n".join(combined_text_parts)[:12000],
        },
    }
