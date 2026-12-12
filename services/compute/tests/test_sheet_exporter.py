"""Tests for deterministic STEP -> 2D orthographic DXF/PDF/SVG exporter."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

import ezdxf
import pymupdf
import pytest
from reportlab.lib.units import mm

from spc_compute import sheet_exporter
from spc_compute.samples import generate_sample_step
from spc_compute.sheet_exporter import generate_orthographic_sheet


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
    )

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

    with pymupdf.open(pdf_path) as pdf:
        page = pdf[0]
        assert (page.rect.width, page.rect.height) == pytest.approx((w * mm, h * mm), abs=0.005)
        assert not page.get_images()
        pdf_text = page.get_text()
        assert all(label in pdf_text for label in labels | {f"SCALE: {ratio}", "REV: D3"})
        assert ("3200 mm" in pdf_text) == (purpose == "permit")
        # The front is the first group of dark outlines. Its plot location matches SVG.
        outlines = [
            item["rect"] for item in page.get_drawings()
            if item["color"] == pytest.approx((15 / 255, 23 / 255, 42 / 255), abs=1e-6)
            and item["width"] == pytest.approx(0.35 * mm)
        ]
        assert len(outlines) >= len(front_polylines)
        for rect, points in zip(outlines, front_polylines):
            px, py = zip(*points)
            assert tuple(rect) == pytest.approx((min(px) * mm, min(py) * mm, max(px) * mm, max(py) * mm), abs=0.01)


def test_plot_omits_disabled_hidden_and_isometric_layers(tmp_path: Path) -> None:
    step = generate_sample_step("channel_sign_plate", tmp_path / "plate.step")
    pdf_path = tmp_path / "sheet.pdf"
    meta = generate_orthographic_sheet(
        step, {"format": "pdf", "includeIsometric": False, "includeHiddenLines": False}, pdf_path,
    )
    assert "iso" not in meta["views"]
    assert "ISOMETRIC" not in meta["svgPreview"]
    assert "#9ca3af" not in meta["svgPreview"]
    with pymupdf.open(pdf_path) as pdf:
        page = pdf[0]
        assert "ISOMETRIC" not in page.get_text()
        hidden_color = pytest.approx((156 / 255, 163 / 255, 175 / 255), abs=1e-6)
        assert all(item["color"] != hidden_color for item in page.get_drawings())
