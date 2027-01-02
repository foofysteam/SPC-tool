"""Exercise API-authored fields with real OCCT geometry, including exported STEP."""

import base64
import math
import re
import xml.etree.ElementTree as ET
from pathlib import Path

import cadquery as cq
import pytest
from fastapi.testclient import TestClient
from OCP.Interface import Interface_Static
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

from spc_compute.cad_engine import load_step_parts
from spc_compute.server import app


@pytest.fixture(scope="module")
def plate():
    with TestClient(app) as client:
        response = client.post("/samples/generate", json={"sampleId": "channel_sign_plate"})
        response.raise_for_status()
        yield client, response.json()


def _rebuild(plate, ops):
    client, sample = plate
    response = client.post(
        "/cad/rebuild", json={"sourceStepBase64": sample["stepBase64"], "ops": ops}
    )
    response.raise_for_status()
    return response.json()


@pytest.mark.parametrize(
    "op, expected",
    [
        ({"mode": "target_dims", "targetX": 720, "targetY": 18, "targetZ": 440}, [720, 18, 440]),
        ({"mode": "target_dims", "targetX": 720}, [720, 12, 220]),
        ({"mode": "axis", "fx": 1.2, "fy": 1.5, "fz": 2}, [720, 18, 440]),
        ({"factor": 1.5}, [900, 18, 330]),
    ],
)
def test_scale_modes_use_authored_dimensions_and_keep_planar_faces(plate, op, expected):
    result = _rebuild(plate, [{"type": "scale", **op}])
    assert result["metadata"]["bbox"]["size"] == expected
    assert len(result["metadata"]["parts"][0]["planarFaces"]) >= 6


def test_metadata_names_and_report_unchecked_inputs(plate):
    _, sample = plate
    meta = sample["metadata"]
    assert meta["units"] == "mm"
    assert meta["warnings"] == []
    bounds = meta["parts"][0]["planarFaces"][0]["bounds2d"]
    assert bounds["uMax"] - bounds["uMin"] == pytest.approx(600)
    assert bounds["vMax"] - bounds["vMin"] == pytest.approx(220)
    assert set(meta["dfmCoverage"]["notChecked"]) >= {
        "channel_bender_geometry",
        "weld_clearance",
        "paint_assembly_order",
        "actual_led_cavity_depth",
    }
    assert "dfm_not_checked" in {issue["code"] for issue in meta["dfmIssues"]}


def test_blind_hole_is_offset_and_stops_at_authored_depth_after_step_reimport(plate, tmp_path: Path):
    _, sample = plate
    meta = sample["metadata"]
    face = meta["parts"][0]["planarFaces"][0]
    op = {
        "type": "cutout", "shape": "circle", "partId": face["partId"], "faceId": face["faceId"],
        "xMm": 100, "yMm": -30, "diameterMm": 20, "throughAll": False, "depthMm": 2,
    }
    rebuilt = _rebuild(plate, [op])
    assert meta["volumeMm3"] - rebuilt["metadata"]["volumeMm3"] == pytest.approx(
        200 * math.pi, abs=0.01
    )
    step = tmp_path / "blind.step"
    step.write_bytes(base64.b64decode(rebuilt["stepBase64"]))
    parts, _ = load_step_parts(step)
    part = cq.Shape.cast(parts[0].shape)
    origin, u, v, normal = [cq.Vector(*face[key]) for key in ("origin", "uAxis", "vAxis", "normal")]
    offset = origin + u * 100 - v * 30
    assert not part.isInside(offset - normal)
    assert part.isInside(offset - normal * 3)
    assert part.isInside(origin - normal)


def test_default_cut_is_through_and_respects_part_id(plate):
    client, sample = plate
    meta = sample["metadata"]
    face = meta["parts"][0]["planarFaces"][0]
    op = {
        "type": "cutout", "shape": "circle", "partId": face["partId"], "faceId": face["faceId"],
        "diameterMm": 20,
    }
    rebuilt = _rebuild(plate, [op])
    assert meta["volumeMm3"] - rebuilt["metadata"]["volumeMm3"] == pytest.approx(
        1200 * math.pi, abs=0.01
    )
    response = client.post(
        "/cad/rebuild",
        json={"sourceStepBase64": sample["stepBase64"], "ops": [{**op, "partId": "part_999"}]},
    )
    assert response.status_code == 400
    assert "part_999" in response.json()["detail"]


def test_hole_pattern_pitches_are_applied_in_face_coordinates(plate, tmp_path: Path):
    _, sample = plate
    face = sample["metadata"]["parts"][0]["planarFaces"][0]
    result = _rebuild(plate, [{
        "type": "cutout", "shape": "hole_pattern", "partId": face["partId"], "faceId": face["faceId"],
        "cols": 2, "rows": 2, "pitchXMm": 160, "pitchYMm": 90, "diameterMm": 12,
    }])
    step = tmp_path / "pattern.step"
    step.write_bytes(base64.b64decode(result["stepBase64"]))
    parts, _ = load_step_parts(step)
    part = cq.Shape.cast(parts[0].shape)
    origin, u, v, normal = [cq.Vector(*face[key]) for key in ("origin", "uAxis", "vAxis", "normal")]
    for x in (-80, 80):
        for y in (-45, 45):
            assert not part.isInside(origin + u * x + v * y - normal * 6)
    assert part.isInside(origin + u * 20 + v * 20 - normal * 6)


def test_uv_decal_response_uses_api_shape_and_remains_visual_only(plate):
    _, sample = plate
    face = sample["metadata"]["parts"][0]["planarFaces"][0]
    result = _rebuild(plate, [{
        "type": "artwork", "id": "test-decal", "source": "text", "mode": "uv_decal",
        "partId": face["partId"], "faceId": face["faceId"], "text": "Label",
        "xMm": 12, "yMm": -8, "fontSizeMm": 27, "materialId": "powder_coat_black",
    }])
    assert result["metadata"]["uvDecals"] == [{
        "opId": "test-decal", "source": "text",
        "partId": face["partId"], "faceId": face["faceId"], "text": "Label",
        "xMm": 12, "yMm": -8, "fontSizeMm": 27, "materialId": "powder_coat_black",
    }]
    assert result["metadata"]["volumeMm3"] == sample["metadata"]["volumeMm3"]


def test_sheet_mode_and_paper_are_used_on_worker(plate):
    client, sample = plate
    response = client.post("/cad/sheet", json={
        "stepBase64": sample["stepBase64"],
        "options": {
            "format": "svg", "paperSize": "A3", "sheetMode": "permit",
            "sheetSize": "A1", "purpose": "fabrication", "projection": "first_angle",
            "title": "Sample Plate", "revision": "D3",
        },
    })
    response.raise_for_status()
    result = response.json()
    assert result["meta"]["paperSize"] == "A1"
    assert result["meta"]["sheetMode"] == "fabrication"
    assert result["meta"]["scaleRatio"] == "1:2"
    svg = base64.b64decode(result["fileBase64"]).decode()
    assert re.search(r'width="841(?:\.0+)?mm" height="594(?:\.0+)?mm"', svg)
    assert "FABRICATION HANDOFF" in svg and "1ST ANGLE PROJECTION" in svg
    assert "Sample Plate" in svg and "REV: D3" in svg and "SCALE: 1:2" in svg


def test_default_isometric_view_fits_a1_and_front_outline_matches_scale(plate):
    client, _ = plate
    scaled = _rebuild(plate, [{"type": "scale", "factor": 1.5}])
    response = client.post("/cad/sheet", json={
        "stepBase64": scaled["stepBase64"],
        "options": {
            "format": "svg", "sheetSize": "A1", "purpose": "fabrication",
            "projection": "first_angle",
        },
    })
    response.raise_for_status()
    result = response.json()
    root = ET.fromstring(base64.b64decode(result["fileBase64"]))
    width = float(root.attrib["width"].removesuffix("mm"))
    height = float(root.attrib["height"].removesuffix("mm"))
    view_polylines = []
    for element in root:
        if element.tag.endswith("polyline"):
            points = [tuple(map(float, xy.split(","))) for xy in element.attrib["points"].split()]
            assert all(10 <= x <= width - 10 and 10 <= y <= height - 10 for x, y in points)
            view_polylines.append(points)
        if element.text == "FRONT ELEVATION":
            # The first emitted view is the front. Crop no points and measure its plotted span.
            front_x = [x for points in view_polylines for x, _ in points]
    denominator = float(result["meta"]["scaleRatio"].split(":")[1])
    assert max(front_x) - min(front_x) == pytest.approx(900 / denominator, abs=0.02)
    assert "iso" in result["meta"]["views"]


def test_ingest_inch_compound_has_mm_geometry_and_keeps_source_units(plate, tmp_path: Path):
    client, _ = plate
    first = cq.Solid.makeBox(25.4, 12.7, 6.35)
    second = cq.Solid.makeBox(12.7, 12.7, 6.35, cq.Vector(38.1, 0, 0))
    compound = cq.Compound.makeCompound([first, second])
    step = tmp_path / "inch-compound.step"
    writer = STEPControl_Writer()
    former_output_unit = Interface_Static.CVal_s("write.step.unit")
    try:
        assert Interface_Static.SetCVal_s("xstep.cascade.unit", "MM")
        assert Interface_Static.SetCVal_s("write.step.unit", "INCH")
        assert int(writer.Transfer(compound.wrapped, STEPControl_AsIs)) == 1
        assert int(writer.Write(str(step))) == 1
    finally:
        Interface_Static.SetCVal_s("write.step.unit", former_output_unit)
    # Check the file really uses an inch STEP conversion, not just a filename.
    assert "CONVERSION_BASED_UNIT('INCH'," in step.read_text().upper()
    result = client.post("/cad/ingest", json={
        "filename": step.name,
        "stepBase64": base64.b64encode(step.read_bytes()).decode(),
    })
    result.raise_for_status()
    meta = result.json()["metadata"]
    assert meta["units"] == "mm"
    assert meta["sourceUnits"] == "in"
    assert meta["solidCount"] == 2
    assert meta["bbox"]["size"] == [50.8, 12.7, 6.35]
