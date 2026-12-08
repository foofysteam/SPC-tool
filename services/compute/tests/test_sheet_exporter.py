"""Tests for deterministic STEP -> 2D orthographic DXF/PDF/SVG exporter."""

from __future__ import annotations

from pathlib import Path

import ezdxf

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
    assert len(dims) >= 3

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
