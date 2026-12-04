import base64
import json
import subprocess
import sys

import pymupdf

from spc_compute.pdf_ingest import inspect_and_extract_pdf


def _make_brand_pdf() -> bytes:
    doc = pymupdf.open()
    p1 = doc.new_page(width=595, height=842)
    p1.draw_rect(pymupdf.Rect(40, 40, 200, 120), fill=(0.145, 0.388, 0.922))  # #2563eb
    p1.insert_text((40, 160), "Apex Spatial Brand Book — Primary Accent #2563EB", fontsize=14)
    p1.insert_text((40, 190), "Fascia Sign Size: 1800 x 450 x 75 mm", fontsize=12)

    p2 = doc.new_page(width=595, height=842)
    p2.draw_rect(pymupdf.Rect(40, 40, 200, 120), fill=(0.863, 0.149, 0.149))  # #dc2626
    p2.insert_text((40, 160), "Page 2 Secondary Spec RAL 3020 #DC2626", fontsize=14)
    data = doc.tobytes()
    doc.close()
    return data


def test_pdf_ingest_extracts_thumbnails_swatches_and_dimensions() -> None:
    pdf_bytes = _make_brand_pdf()
    result = inspect_and_extract_pdf(pdf_bytes)

    assert result["pageCount"] == 2
    assert result["selectedPages"] == [1, 2]
    assert result["workerEngine"].startswith("pymupdf-")
    assert len(result["pages"]) == 2

    page1 = result["pages"][0]
    thumb_bytes = base64.b64decode(page1["thumbnailBase64"])
    assert thumb_bytes[:8] == b"\x89PNG\r\n\x1a\n"
    assert "#2563eb" in page1["extractedColorsHex"]
    assert "Apex Spatial Brand Book" in page1["textPreview"]
    assert "1800 x 450 x 75 mm" in result["summary"]["dimensionsMentioned"]


def test_pdf_ingest_respects_selected_pages_via_cli(tmp_path) -> None:
    pdf_path = tmp_path / "brand.pdf"
    pdf_path.write_bytes(_make_brand_pdf())

    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "spc_compute.cli",
            "pdf-ingest",
            "--input",
            str(pdf_path),
            "--pages",
            "2",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    parsed = json.loads(proc.stdout)
    assert parsed["pageCount"] == 2
    assert parsed["selectedPages"] == [2]
    assert len(parsed["pages"]) == 1
    assert "#dc2626" in parsed["pages"][0]["extractedColorsHex"]
