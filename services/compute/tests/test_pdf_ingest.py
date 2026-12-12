import base64
import json
import subprocess
import sys

import pdfplumber
import pymupdf
from fastapi.testclient import TestClient
from pdfplumber.page import Page

from spc_compute.pdf_ingest import inspect_and_extract_pdf
from spc_compute.server import app


def _make_brand_pdf() -> bytes:
    doc = pymupdf.open()
    p1 = doc.new_page(width=595, height=842)
    p1.draw_rect(pymupdf.Rect(40, 40, 200, 120), fill=(0.145, 0.388, 0.922))  # #2563eb
    p1.insert_text((40, 160), "Apex Spatial Brand Book — Primary Accent #2563EB", fontsize=14)
    p1.insert_text((40, 190), "Fascia Sign Size: 1800 x 450 x 75 mm", fontsize=12)
    _draw_finish_table(p1, "Brushed brass")

    p2 = doc.new_page(width=595, height=842)
    p2.draw_rect(pymupdf.Rect(40, 40, 200, 120), fill=(0.863, 0.149, 0.149))  # #dc2626
    p2.insert_text((40, 160), "Page 2 Secondary Spec RAL 3020 #DC2626", fontsize=14)
    _draw_finish_table(p2, "Satin powder coat")
    data = doc.tobytes()
    doc.close()
    return data


def _draw_finish_table(page: pymupdf.Page, finish: str) -> None:
    for x in (40, 150, 280):
        page.draw_line((x, 240), (x, 300))
    for y in (240, 260, 280, 300):
        page.draw_line((40, y), (280, y))
    for point, text in [
        ((45, 254), "Sign type"),
        ((155, 254), "Finish"),
        ((45, 274), "Halo letters"),
        ((155, 274), finish),
        ((45, 294), "Panel"),
    ]:
        page.insert_text(point, text)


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


def test_preview_only_does_not_open_pdfplumber(monkeypatch) -> None:
    opened = []

    def unexpected_open(*args, **kwargs):
        opened.append(True)
        raise AssertionError("Preview-only ingestion must not open pdfplumber")

    monkeypatch.setattr(pdfplumber, "open", unexpected_open)
    for selection in (None, []):
        result = inspect_and_extract_pdf(_make_brand_pdf(), selected_pages=selection)
        assert all("tableExtraction" not in p for p in result["pages"])
    assert not opened


def test_pdfplumber_only_extracts_explicitly_selected_pages(monkeypatch) -> None:
    extracted_pages = []
    original = Page.extract_tables

    def record_extraction(page, *args, **kwargs):
        extracted_pages.append(page.page_number)
        return original(page, *args, **kwargs)

    monkeypatch.setattr(Page, "extract_tables", record_extraction)
    result = inspect_and_extract_pdf(_make_brand_pdf(), selected_pages=[2, 2])
    assert extracted_pages == [2]
    assert result["pages"][0]["tableExtraction"] == {
        "status": "complete",
        "tables": [
            {"rows": [
                ["Sign type", "Finish"],
                ["Halo letters", "Satin powder coat"],
                ["Panel", None],
            ]}
        ],
        "truncated": False,
    }


def test_table_failure_and_no_table_do_not_discard_pymupdf_output(monkeypatch) -> None:
    def extract(page, *args, **kwargs):
        if page.page_number == 1:
            raise ValueError("private PDF content")
        return []

    monkeypatch.setattr(Page, "extract_tables", extract)
    first, second = inspect_and_extract_pdf(_make_brand_pdf(), selected_pages=[1, 2])["pages"]
    assert first["tableExtraction"] == {"status": "unavailable"}
    assert second["tableExtraction"] == {"status": "complete", "tables": [], "truncated": False}
    assert first["thumbnailBase64"]
    assert "#dc2626" in second["extractedColorsHex"]


def test_image_only_table_is_not_ocr_extracted() -> None:
    with pymupdf.open(stream=_make_brand_pdf(), filetype="pdf") as source:
        image = source[0].get_pixmap()
        with pymupdf.open() as scan:
            page = scan.new_page(width=595, height=842)
            page.insert_image(page.rect, pixmap=image)
            data = scan.tobytes()
    result = inspect_and_extract_pdf(data, selected_pages=[1])["pages"][0]
    assert result["imageCount"] == 1
    assert result["tableExtraction"] == {"status": "complete", "tables": [], "truncated": False}


def test_secondary_parser_open_failure_keeps_selected_pages(monkeypatch) -> None:
    def fail_open(*args, **kwargs):
        raise ValueError("private PDF content")

    monkeypatch.setattr(pdfplumber, "open", fail_open)
    pages = inspect_and_extract_pdf(_make_brand_pdf(), selected_pages=[1, 2])["pages"]
    assert all(p["tableExtraction"] == {"status": "unavailable"} for p in pages)
    assert all(p["textPreview"] for p in pages)


def test_table_output_is_bounded_and_normalizes_cells(monkeypatch) -> None:
    row = [" finish\n" + ("é" * 200), None] + ["spare"] * 8
    monkeypatch.setattr(Page, "extract_tables", lambda page: [[row] * 14] * 5)
    page = inspect_and_extract_pdf(_make_brand_pdf(), selected_pages=[1])["pages"][0]
    tables = page["tableExtraction"]
    assert tables["truncated"] is True
    assert len(tables["tables"]) == 3
    rows = tables["tables"][0]["rows"]
    assert len(rows) == 12
    assert len(rows[0]) == 8
    assert rows[0][0] == "finish " + ("é" * 112) + "…"
    assert rows[0][1] is None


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
    assert parsed["pages"][0]["tableExtraction"]["tables"][0]["rows"][1][1] == "Satin powder coat"


def test_http_worker_serves_pdf_and_cad_on_same_process() -> None:
    with TestClient(app) as client:
        assert {"pdf-ingest", "cad"} <= set(client.get("/health").json()["workers"])
        assert client.get("/samples").json()["samples"]
        response = client.post(
            "/jobs/pdf-ingest",
            json={"pdfBase64": base64.b64encode(_make_brand_pdf()).decode(), "selectedPages": [2]},
        )
        assert response.status_code == 200
        assert response.json()["selectedPages"] == [2]
        assert "#dc2626" in response.json()["pages"][0]["extractedColorsHex"]
        assert response.json()["pages"][0]["tableExtraction"]["status"] == "complete"
        assert client.post("/jobs/pdf-ingest", json={"pdfBase64": "%"}).status_code == 400
