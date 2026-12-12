import base64
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

import pdfplumber
from fastapi.testclient import TestClient
from pdfplumber.page import Page
from PIL import Image, ImageDraw
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from spc_compute.pdf_ingest import inspect_and_extract_pdf
from spc_compute.server import app


def _make_brand_pdf() -> bytes:
    buf = BytesIO()
    pdf = Canvas(buf, pagesize=(595, 842))
    for text, color, finish in [
        ("Apex Spatial Brand Book — Primary Accent #2563EB", "#0f766e", "Brushed brass"),
        ("Page 2 Secondary Spec RAL 3020 #DC2626", "#dc2626", "Satin powder coat"),
    ]:
        pdf.setFillColor(HexColor(color))
        pdf.setStrokeColor(HexColor("#5b21b6"))
        pdf.rect(40, 722, 160, 80, stroke=1, fill=1)
        pdf.setFillColor(HexColor("#000000"))
        pdf.setStrokeColor(HexColor("#000000"))
        pdf.setFont("Helvetica", 14)
        pdf.drawString(40, 682, text)
        pdf.setFont("Helvetica", 12)
        pdf.drawString(40, 652, "Fascia Sign Size: 1800 x 450 x 75 mm")
        _draw_finish_table(pdf, finish)
        pdf.showPage()
    pdf.save()
    return buf.getvalue()


def _draw_finish_table(page: Canvas, finish: str) -> None:
    for x in (40, 150, 280):
        page.line(x, 602, x, 542)
    for y in (240, 260, 280, 300):
        page.line(40, 842 - y, 280, 842 - y)
    for (x, y), text in [
        ((45, 254), "Sign type"),
        ((155, 254), "Finish"),
        ((45, 274), "Halo letters"),
        ((155, 274), finish),
        ((45, 294), "Panel"),
    ]:
        page.drawString(x, 842 - y, text)


def test_pdf_ingest_extracts_thumbnails_swatches_and_dimensions() -> None:
    pdf_bytes = _make_brand_pdf()
    result = inspect_and_extract_pdf(pdf_bytes)

    assert result["pageCount"] == 2
    assert result["selectedPages"] == [1, 2]
    assert result["workerEngine"].startswith("pypdfium2-")
    assert len(result["pages"]) == 2

    page1 = result["pages"][0]
    thumb_bytes = base64.b64decode(page1["thumbnailBase64"])
    assert thumb_bytes[:8] == b"\x89PNG\r\n\x1a\n"
    assert {"#2563eb", "#0f766e", "#5b21b6"} <= set(page1["extractedColorsHex"])
    assert "Apex Spatial Brand Book — Primary Accent" in page1["textPreview"]
    assert page1["fonts"] == ["Helvetica"]
    assert (page1["widthPt"], page1["heightPt"]) == (595, 842)
    with Image.open(BytesIO(thumb_bytes)) as thumbnail:
        assert max(thumbnail.size) == 720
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


def test_table_failure_and_no_table_do_not_discard_pdfium_output(monkeypatch) -> None:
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
    buf = BytesIO()
    scan = Canvas(buf, pagesize=(595, 842))
    with Image.new("RGB", (200, 120), "white") as image:
        ImageDraw.Draw(image).text((20, 20), "Scan text", fill="black")
        scan.drawImage(ImageReader(image), 40, 600, 400, 240)
    scan.save()
    result = inspect_and_extract_pdf(buf.getvalue(), selected_pages=[1])["pages"][0]
    assert result["imageCount"] == 1
    assert result["fullText"] == ""
    assert result["tableExtraction"] == {"status": "complete", "tables": [], "truncated": False}
    [embedded] = result["embeddedImages"]
    assert embedded["mimeType"] == "image/png"
    with Image.open(BytesIO(base64.b64decode(embedded["base64"]))) as image:
        assert image.size == (embedded["width"], embedded["height"]) == (200, 120)
    preview = inspect_and_extract_pdf(buf.getvalue(), extract_embedded_images=False)["pages"][0]
    assert preview["imageCount"] == 1
    assert preview["embeddedImages"] == []


def test_thumbnail_stays_bounded_for_large_rotated_page() -> None:
    buf = BytesIO()
    pdf = Canvas(buf, pagesize=(8000, 12000))
    pdf.setPageRotation(90)
    pdf.drawString(40, 60, "Large drawing")
    pdf.save()
    [page] = inspect_and_extract_pdf(buf.getvalue())["pages"]
    assert (page["widthPt"], page["heightPt"]) == (8000, 12000)
    assert "Large drawing" in page["fullText"]
    with Image.open(BytesIO(base64.b64decode(page["thumbnailBase64"]))) as thumbnail:
        assert max(thumbnail.size) == 720


def test_parallel_requests_keep_page_selection_isolated() -> None:
    data = _make_brand_pdf()
    selections = [[1], [2]] * 4
    with ThreadPoolExecutor(max_workers=4) as executor:
        receipts = list(executor.map(lambda pages: inspect_and_extract_pdf(data, pages), selections))
    assert [r["selectedPages"] for r in receipts] == selections
    for receipt, [page_number] in zip(receipts, selections, strict=True):
        [page] = receipt["pages"]
        expected = "Brushed brass" if page_number == 1 else "Satin powder coat"
        assert page["tableExtraction"]["tables"][0]["rows"][1][1] == expected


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
        malformed = client.post("/jobs/pdf-ingest", json={"pdfBase64": "bm90IGEgUERG"})
        assert malformed.status_code == 422
