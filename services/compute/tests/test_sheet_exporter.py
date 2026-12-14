"""Tests for deterministic STEP -> 2D orthographic DXF/PDF/SVG exporter."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

import ezdxf
import pdfplumber
import pypdfium2
import pytest
from pypdfium2.raw import FPDF_PAGEOBJ_IMAGE
from reportlab.lib.units import mm

from spc_compute import sheet_exporter
from spc_compute.samples import generate_sample_step
from spc_compute.sheet_exporter import generate_orthographic_sheet


OUTLINE_COLOR = (15 / 255, 23 / 255, 42 / 255)
HIDDEN_COLOR = (156 / 255, 163 / 255, 175 / 255)


def _pdf_strokes(page):
    return [
        path
        for kind in ("line", "rect", "curve")
        for path in page.objects.get(kind, [])
        if path["stroke"]
    ]


def test_dxf_export_true_one_to_one_scale_and_layers(tmp_path: Path) -> None:
    step_path = generate_sample_step("channel_sign_plate", tmp_path / "plate.step")
    dxf_path = tmp_path / "fabrication.dxf"

    meta = generate_orthographic_sheet(
        step_path=step_path,
        options={
            "format": "dxf",
            "sheetMode": "fabrication",
            "projection": "third_angle",
            "title": "Lobby Sign Backplate",
            "projectName": "Acme HQ",
            "drawingNumber": "SPC-FAB-01",
            "revision": "B",
        },
        output_path=dxf_path,
        applied_materials={"part:part_0": {"materialId": "powder_coat_black"}},
    )

    assert "partSchedule" not in meta and "modelRevision" not in meta
    assert meta["scaleRatio"] == "1:1"
    assert meta["units"] == "mm"
    assert meta["bboxMm"] == [600.0, 12.0, 220.0]
    assert meta["paperSize"] is None
    assert meta["artifactKind"] == "model_space_projection"
    assert meta["sheetMode"] == "fabrication"
    assert meta["title"] == "Lobby Sign Backplate"
    assert meta["revision"] == "B"

    doc = ezdxf.readfile(str(dxf_path))
    assert doc.header["$INSUNITS"] == 4
    assert doc.header["$MEASUREMENT"] == 1

    layer_names = {layer.dxf.name for layer in doc.layers}
    assert {"OUTLINE", "HIDDEN", "CENTERLINE", "DIMENSIONS", "TITLE_BLOCK", "ANNOTATIONS"}.issubset(layer_names)

    msp = doc.modelspace()
    labels = [e.dxf.text for e in msp if e.dxftype() == "TEXT"]
    assert any("1:1 MODEL-SPACE PROJECTION, NOT CNC CUT PATHS" in label for label in labels)
    assert any("REV: B" in label for label in labels)
    assert "FINISH (VISUAL)" in labels
    assert "Powder Coat Matte Black (RAL 9005)" in labels
    assert labels.count("Unspecified") == 3  # stock, thickness and screws, not bounding-box guesses
    dims = [e for e in msp if e.dxftype() == "DIMENSION"]
    assert sorted(e.get_measurement() for e in dims) == pytest.approx([12.0, 220.0, 600.0])

    # Verify Front view OUTLINE geometry sits at true 1:1 mm (600 x 220 mm)
    front_polylines = [
        e
        for e in msp
        if e.dxf.layer == "OUTLINE"
        and e.dxftype() == "LWPOLYLINE"
        and all(-1.0 <= pt[0] <= 601.0 and -1.0 <= pt[1] <= 221.0 for pt in e.get_points("xy"))
    ]
    assert len(front_polylines) > 0
    xs = [pt[0] for pl in front_polylines for pt in pl.get_points("xy")]
    ys = [pt[1] for pl in front_polylines for pt in pl.get_points("xy")]
    assert abs((max(xs) - min(xs)) - 600.0) < 0.2
    assert abs((max(ys) - min(ys)) - 220.0) < 0.2


def test_svg_and_pdf_permit_sheet_exports(tmp_path: Path) -> None:
    step_path = generate_sample_step("layered_lightbox", tmp_path / "lightbox.step")

    svg_path = tmp_path / "permit.svg"
    svg_meta = generate_orthographic_sheet(
        step_path=step_path,
        options={
            "format": "svg",
            "sheetMode": "permit",
            "projection": "third_angle",
            "paperSize": "A3",
            "title": "Storefront Illuminated Sign",
            "projectName": "SpaceCrafter Retail",
            "drawingNumber": "SPC-PER-102",
            "revision": "A",
            "elevationAboveGradeMm": 3200,
        },
        output_path=svg_path,
    )
    svg_text = svg_path.read_text(encoding="utf-8")
    assert "PERMIT DRAFT" in svg_text
    assert "Verify jurisdiction, elevation, attachment and specifications." in svg_text
    assert "compliant" not in svg_text
    assert "FRONT ELEVATION" in svg_text
    assert "TOP PLAN" in svg_text
    assert "RIGHT SIDE" in svg_text
    assert "ISOMETRIC" in svg_text
    assert "500.0 mm" in svg_text
    assert "240.0 mm" in svg_text
    assert "3RD ANGLE PROJECTION" in svg_text
    assert "3200 mm" in svg_text
    assert "STOCK MATERIAL" in svg_text and "FINISH (VISUAL)" in svg_text
    assert "MATERIAL &amp; FINISH SCHEDULE" not in svg_text
    assert ">Unspecified<" in svg_text
    assert svg_meta["paperSize"] == "A3"

    pdf_path = tmp_path / "permit.pdf"
    pdf_meta = generate_orthographic_sheet(
        step_path=step_path,
        options={
            "format": "pdf",
            "sheetMode": "permit",
            "projection": "first_angle",
            "paperSize": "ANSI_C",
            "title": "Storefront Illuminated Sign",
            "projectName": "SpaceCrafter Retail",
            "drawingNumber": "SPC-PER-102",
            "revision": "A",
        },
        output_path=pdf_path,
    )
    pdf_bytes = pdf_path.read_bytes()
    assert pdf_bytes.startswith(b"%PDF-")
    assert len(pdf_bytes) > 2000
    assert pdf_meta["format"] == "pdf"


@pytest.mark.parametrize(
    "size,purpose,projection,mode_label,projection_label,page_size,wanted_scale",
    [
        ("A1", "fabrication", "first_angle", "FABRICATION HANDOFF", "1ST ANGLE PROJECTION", (841, 594), 2),
        ("A3", "permit", "third_angle", "PERMIT DRAFT", "3RD ANGLE PROJECTION", (420, 297), 4),
    ],
)
def test_plot_artifacts_share_page_geometry_and_labels(
    tmp_path, size, purpose, projection, mode_label, projection_label, page_size, wanted_scale,
) -> None:
    step = generate_sample_step("channel_sign_plate", tmp_path / "plate.step")
    options = {
        "sheetSize": size, "purpose": purpose, "projection": projection,
        "paperSize": "ANSI_C", "sheetMode": "permit" if purpose == "fabrication" else "fabrication",
        "title": "Lobby <West> & Sign", "revision": "D3", "elevationAboveGradeMm": 3200,
    }
    svg_path = tmp_path / "sheet.svg"
    pdf_path = tmp_path / "sheet.pdf"
    svg_meta = generate_orthographic_sheet(step, {**options, "format": "svg"}, svg_path)
    with patch.object(sheet_exporter, "_compute_views", wraps=sheet_exporter._compute_views) as compute_views:
        pdf_meta = generate_orthographic_sheet(step, {**options, "format": "pdf"}, pdf_path)
        assert compute_views.call_count == 1, "PDF and its SVG preview must use the same projected DXF"

    w, h = page_size
    ratio = f"1:{wanted_scale}"
    assert svg_meta["sheetMode"] == purpose
    assert svg_meta["paperSize"] == size
    assert svg_meta["projection"] == projection
    assert svg_meta["scaleRatio"] == ratio
    assert pdf_meta == {**svg_meta, "format": "pdf"}
    root = ET.fromstring(svg_path.read_text())
    assert pdf_meta["svgPreview"] == svg_path.read_text()
    assert float(root.attrib["width"].removesuffix("mm")) == w
    assert float(root.attrib["height"].removesuffix("mm")) == h
    assert "#9ca3af" in pdf_meta["svgPreview"]  # Hidden linework is plotted by default.

    svg_text = {node.text: node for node in root.iter() if node.tag.endswith("}text")}
    labels = {"Lobby <West> & Sign", mode_label, projection_label, "600.0 mm", "220.0 mm", "12.0 mm"}
    assert labels <= svg_text.keys()
    assert any(f"SCALE: {ratio}" in text for text in svg_text)
    is_first_angle = projection == "first_angle"
    assert (float(svg_text["RIGHT SIDE"].attrib["x"]) < float(svg_text["FRONT ELEVATION"].attrib["x"])) == is_first_angle
    assert (float(svg_text["TOP PLAN"].attrib["y"]) > float(svg_text["FRONT ELEVATION"].attrib["y"])) == is_first_angle

    # Compare plotted outline coordinates, not only the scale printed in the title.
    front_polylines = []
    for node in root:
        if node.text == "FRONT ELEVATION":
            break
        if node.tag.endswith("}polyline"):
            front_polylines.append([tuple(map(float, xy.split(","))) for xy in node.attrib["points"].split()])
    xs, ys = zip(*(point for outline in front_polylines for point in outline))
    assert max(xs) - min(xs) == pytest.approx(600 / wanted_scale, abs=0.01)
    assert max(ys) - min(ys) == pytest.approx(220 / wanted_scale, abs=0.01)

    with pypdfium2.PdfDocument(pdf_path) as pdf:
        assert len(pdf) == 1
        page = pdf[0]
        assert page.get_size() == pytest.approx((w * mm, h * mm), abs=0.005)
        assert not list(page.get_objects(filter=[FPDF_PAGEOBJ_IMAGE]))
        pdf_text = page.get_textpage().get_text_bounded()
    for label in labels | {f"SCALE: {ratio}", "REV: D3"}:
        assert label in pdf_text
    assert ("3200 mm" in pdf_text) == (purpose == "permit")

    # pdfplumber gives unpadded path bounds in points from the top left, like
    # the SVG after unit conversion. It groups straight and curved paths by
    # type, so identify the front outlines by their plotted footprint.
    with pdfplumber.open(pdf_path) as pdf:
        strokes = _pdf_strokes(pdf.pages[0])
    assert any(path["stroking_color"] == pytest.approx(HIDDEN_COLOR, abs=1e-6) for path in strokes)
    tolerance = 0.01  # pt
    left, top, right, bottom = (edge * mm for edge in (min(xs), min(ys), max(xs), max(ys)))
    front_outlines = [
        (path["x0"], path["top"], path["x1"], path["bottom"])
        for path in strokes
        if path["stroking_color"] == pytest.approx(OUTLINE_COLOR, abs=1e-6)
        and path["linewidth"] == pytest.approx(0.35 * mm)
        and left - tolerance <= path["x0"] <= path["x1"] <= right + tolerance
        and top - tolerance <= path["top"] <= path["bottom"] <= bottom + tolerance
    ]
    assert len(front_outlines) == len(front_polylines)
    for points in front_polylines:
        px, py = zip(*points)
        expected = (min(px) * mm, min(py) * mm, max(px) * mm, max(py) * mm)
        assert sum(bounds == pytest.approx(expected, abs=tolerance) for bounds in front_outlines) == 1


def test_plot_omits_disabled_hidden_and_isometric_layers(tmp_path: Path) -> None:
    step = generate_sample_step("channel_sign_plate", tmp_path / "plate.step")
    pdf_path = tmp_path / "sheet.pdf"
    meta = generate_orthographic_sheet(
        step, {"format": "pdf", "includeIsometric": False, "includeHiddenLines": False}, pdf_path,
    )
    assert "iso" not in meta["views"]
    assert "ISOMETRIC" not in meta["svgPreview"]
    assert "#9ca3af" not in meta["svgPreview"]
    with pypdfium2.PdfDocument(pdf_path) as pdf:
        pdf_text = pdf[0].get_textpage().get_text_bounded()
    assert "FRONT ELEVATION" in pdf_text
    assert "ISOMETRIC" not in pdf_text
    with pdfplumber.open(pdf_path) as pdf:
        strokes = _pdf_strokes(pdf.pages[0])
        assert strokes
        hidden_color = pytest.approx(HIDDEN_COLOR, abs=1e-6)
        assert all(path["stroking_color"] != hidden_color for path in strokes)


def _artifact_text(path: Path) -> str:
    if path.suffix == ".pdf":
        with pypdfium2.PdfDocument(path) as pdf:
            assert len(pdf) == 1
            return pdf[0].get_textpage().get_text_bounded()
    if path.suffix == ".dxf":
        doc = ezdxf.readfile(path)
        return "\n".join(e.dxf.text for e in doc.modelspace().query("TEXT"))
    return "\n".join(node.text for node in ET.parse(path).findall(".//{*}text") if node.text)


def _pdf_part_rows(path: Path) -> list[list[str]]:
    with pdfplumber.open(path) as pdf:
        # Ignore the merged cells spanning the title block's extra dividers.
        return [
            [cell for cell in row if cell is not None]
            for row in pdf.pages[0].extract_table()
            if row[0] and row[0].startswith("[part_")
        ]


@pytest.mark.parametrize("fmt", ["pdf", "svg", "dxf"])
def test_review_schedule_uses_studio_parts_not_step_solids(tmp_path: Path, fmt: str) -> None:
    # Intentionally different IDs, names, finishes and row count from the reimport.
    step = generate_sample_step("channel_sign_plate", tmp_path / "plate.step")
    artifact = tmp_path / f"review.{fmt}"
    schedule = [
        {
            "partId": "part_7", "name": "Back & trim", "finish": "Satin black",
            "stock": "Aluminium 5052", "thicknessMm": 1.25,
            "screws": {"mode": "specified", "size": "M4", "lengthMm": 16.5, "count": 12},
        },
        {
            "partId": "part_2", "name": "Diffuser", "finish": "Frosted",
            "stock": "Cast acrylic", "thicknessMm": None, "screws": {"mode": "none"},
        },
        {
            "partId": "part_9", "name": "Edge", "finish": "Brushed",
            "stock": None, "thicknessMm": 2, "screws": {"mode": "unspecified"},
        },
    ]
    revision = "01234567-89ab-cdef-fedc-ba9876543210"
    meta = generate_orthographic_sheet(
        step, {"format": fmt, "partSchedule": deepcopy(schedule), "modelRevision": revision, "revision": "E"},
        artifact, applied_materials={"part:part_0": {"materialId": "powder_coat_white"}},
    )
    assert meta["partSchedule"] == schedule and meta["modelRevision"] == revision
    assert meta["bboxMm"] == [600, 12, 220]
    text = _artifact_text(artifact)
    for expected in (
        "MODEL REV: 01234567", "REV: E", "Shop review only", "Hardware not modelled; fit unchecked",
        "STOCK MATERIAL", "THICKNESS", "SCREWS", "FINISH (VISUAL)",
        "[part_7] Back & trim", "Aluminium 5052", "1.25 mm", "M4 x 16.5 mm / qty 12", "Satin black",
        "[part_2] Diffuser", "Cast acrylic", "None", "Frosted", "[part_9] Edge", "2 mm", "Brushed",
    ):
        assert expected in text
    assert text.count("Unspecified") == 3
    for unexpected in ("PARTIAL", revision, "part_0", "Powder Coat", "SignBackplate"):
        assert unexpected not in text
    if fmt == "pdf":
        # PDF text is searchable and each value actually lands in its own row and column.
        assert _pdf_part_rows(artifact) == [
            ["[part_7] Back & trim", "Aluminium 5052", "1.25 mm", "M4 x 16.5 mm / qty 12", "Satin black"],
            ["[part_2] Diffuser", "Cast acrylic", "Unspecified", "None", "Frosted"],
            ["[part_9] Edge", "Unspecified", "2 mm", "Unspecified", "Brushed"],
        ]


@pytest.mark.parametrize("fmt", ["pdf", "svg", "dxf"])
def test_full_width_specs_and_partial_schedule_are_explicit(tmp_path: Path, fmt: str) -> None:
    step = generate_sample_step("layered_lightbox", tmp_path / "assembly.step")
    path = tmp_path / f"large.{fmt}"
    rows = [
        {
            "partId": f"part_{i}", "name": f"Panel {i}", "finish": "White",
            "stock": "W" * 40, "thicknessMm": 2.35,
            "screws": {"mode": "specified", "size": "M" * 24, "lengthMm": 123.45, "count": 9999},
        }
        for i in range(12)
    ]
    # Exercise each partial condition in isolation (SVG: row limit, DXF: long name) and together.
    if fmt != "svg":
        rows[0]["name"] = "W" * 80
    meta = generate_orthographic_sheet(step, {"format": fmt, "partSchedule": deepcopy(rows)}, path)
    assert meta["partSchedule"] == rows
    assert "modelRevision" not in meta
    text = _artifact_text(path)
    count = 12 if fmt == "dxf" else 8
    assert text.count("W" * 40) == count
    assert text.count("M" * 24 + " x 123.45 mm / qty 9999") == count
    assert ("..." in text) == (fmt != "svg")
    assert ("Some fields abbreviated" in text) == (fmt != "svg")
    assert f"PARTIAL ({count} of 12 parts)" in text
    assert "complete parts list in Studio" in text
    assert ("Panel 11" in text) == (fmt == "dxf")
    if fmt == "pdf":
        table = _pdf_part_rows(path)
        assert len(table) == count
        assert table[0][0].endswith("...")
        assert table[0][1:] == ["W" * 40, "2.35 mm", "M" * 24 + " x 123.45 mm / qty 9999", "White"]
