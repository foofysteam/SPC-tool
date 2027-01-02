"""Tests for STEP parsing, GLB export, replayable ops[], and DFM rules."""

from __future__ import annotations

from pathlib import Path

import trimesh

from spc_compute.cad_engine import ingest_step, load_step_parts, replay_ops_and_export
from spc_compute.samples import generate_sample_step


SAMPLE_SVG_LOGO = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <path d="M 10 10 L 90 10 L 90 90 L 10 90 Z M 35 35 L 35 65 L 65 65 L 65 35 Z" />
</svg>"""


def test_blank_starting_solids_are_simple_editable_boxes(tmp_path: Path) -> None:
    plate = ingest_step(
        generate_sample_step("blank_plate", tmp_path / "blank-plate.step"),
        tmp_path / "blank-plate.glb",
    )
    box = ingest_step(
        generate_sample_step("blank_box", tmp_path / "blank-box.step"),
        tmp_path / "blank-box.glb",
    )
    assert plate["metadata"]["solidCount"] == 1
    assert plate["metadata"]["bbox"]["size"] == [400.0, 8.0, 280.0]
    assert plate["metadata"]["parts"][0]["name"] == "StartingPlate"
    assert box["metadata"]["solidCount"] == 1
    assert box["metadata"]["bbox"]["size"] == [300.0, 80.0, 200.0]
    assert box["metadata"]["parts"][0]["name"] == "StartingBox"


def test_ingest_sample_steps_and_glb_conversion(tmp_path: Path) -> None:
    step_path = generate_sample_step("layered_lightbox", tmp_path / "lightbox.step")
    glb_path = tmp_path / "lightbox.glb"

    res = ingest_step(step_path, glb_path)
    meta = res["metadata"]

    assert res["sourceSha256"]
    assert meta["sourceUnits"] == "mm"
    assert meta["solidCount"] == 2
    assert meta["planarFaceCount"] >= 8
    assert meta["bbox"]["size"][0] == 500.0
    assert meta["bbox"]["size"][2] == 240.0
    assert len(meta["parts"][0]["planarFaces"]) > 0
    assert len(meta["parts"][0]["bbox"]["size"]) == 3
    assert meta["parts"][0]["surfaceAreaMm2"] > 0
    assert any(i["code"] == "paint_before_acrylic_order" for i in meta["dfmIssues"])

    loaded = trimesh.load(glb_path)
    assert isinstance(loaded, trimesh.Scene)
    assert len(loaded.geometry) >= 2
    # GLB is in meters (500 mm = 0.5 m)
    extents_m = loaded.extents
    assert abs(extents_m[0] - 0.5) < 0.01


def test_replayable_ops_stack_scale_material_cutout_artwork(tmp_path: Path) -> None:
    src_step = generate_sample_step("channel_sign_plate", tmp_path / "source.step")
    init_glb = tmp_path / "init.glb"
    init = ingest_step(src_step, init_glb)
    init_meta = init["metadata"]
    assert init_meta["bbox"]["size"] == [600.0, 12.0, 220.0]

    # Pick largest planar face (front/back of 600x220 plate)
    front_face_id = init_meta["planarFaces"][0]["faceId"]
    orig_vol = init_meta["volumeMm3"]

    ops = [
        {
            "id": "op-1",
            "type": "scale",
            "mode": "dimensions",
            "targetDimensionsMm": {"x": 1200.0},
            "lockAspect": True,
        },
        {
            "id": "op-2",
            "type": "material_swap",
            "targetKind": "part",
            "targetId": "part_0",
            "materialId": "powder_coat_black",
        },
        {
            "id": "op-3",
            "type": "cutout",
            "faceId": front_face_id,
            "shape": "hole_pattern",
            "uMm": 0.0,
            "vMm": 0.0,
            "diameterMm": 10.0,
            "rows": 2,
            "cols": 2,
            "spacingXMm": 800.0,
            "spacingYMm": 280.0,
            "depthMode": "through_all",
        },
        {
            "id": "op-4",
            "type": "cutout",
            "faceId": front_face_id,
            "shape": "rect",
            "uMm": -220.0,
            "vMm": 0.0,
            "widthMm": 60.0,
            "heightMm": 40.0,
            "cornerRadiusMm": 0.0,
            "depthMode": "through_all",
        },
        {
            "id": "op-5",
            "type": "artwork",
            "faceId": front_face_id,
            "sourceType": "text",
            "mode": "emboss",
            "text": "SPC",
            "uMm": 60.0,
            "vMm": 0.0,
            "fontSizeMm": 48.0,
            "depthMm": 5.0,
        },
        {
            "id": "op-6",
            "type": "artwork",
            "faceId": front_face_id,
            "sourceType": "svg",
            "mode": "mounted_layer",
            "svgContent": SAMPLE_SVG_LOGO,
            "uMm": 260.0,
            "vMm": 0.0,
            "targetWidthMm": 70.0,
            "depthMm": 6.0,
            "standoffMm": 8.0,
            "materialId": "led_warm_3000k",
        },
        {
            "id": "op-7",
            "type": "material_swap",
            "targetKind": "face",
            "targetId": front_face_id,
            "materialId": "satin_brass",
        },
    ]

    out_step = tmp_path / "modified.step"
    out_glb = tmp_path / "modified.glb"
    res = replay_ops_and_export(src_step, ops, out_step, out_glb)
    meta = res["metadata"]

    assert out_step.exists() and out_step.stat().st_size > 1000
    assert out_glb.exists() and out_glb.stat().st_size > 1000

    # Scaled 2x uniformly from 600x12x220 -> 1200x24x440 (+ embossed/mounted Z/Y depth)
    assert abs(meta["bbox"]["size"][0] - 1200.0) < 0.5
    assert abs(meta["bbox"]["size"][2] - 440.0) < 0.5
    # Mounted layer created a second solid part
    assert meta["solidCount"] == 2
    assert meta["parts"][0]["materialId"] == "powder_coat_black"
    assert meta["parts"][1]["materialId"] == "led_warm_3000k"
    assert meta["appliedMaterials"][f"face:{front_face_id}"]["materialId"] == "satin_brass"

    # DFM checks caught sharp rect corner radius, paint+LED order, and shallow LED cavity
    codes = {i["code"] for i in meta["dfmIssues"]}
    assert "cnc_internal_corner_radius" in codes
    assert "paint_before_acrylic_order" in codes

    # Modified STEP reloads cleanly as valid OCCT geometry
    reloaded_parts, _ = load_step_parts(out_step)
    assert len(reloaded_parts) >= 2
    # Source STEP was untouched
    src_parts, _ = load_step_parts(src_step)
    assert len(src_parts) == 1
    assert abs(orig_vol - 600 * 220 * 12) < 5000


def test_deboss_and_uv_decal_modes(tmp_path: Path) -> None:
    src_step = generate_sample_step("mounting_bracket", tmp_path / "bracket.step")
    init = ingest_step(src_step, tmp_path / "init.glb")
    face_id = init["metadata"]["planarFaces"][0]["faceId"]
    orig_vol = init["metadata"]["volumeMm3"]

    ops = [
        {
            "id": "d-1",
            "type": "artwork",
            "faceId": face_id,
            "sourceType": "svg",
            "mode": "deboss",
            "svgContent": SAMPLE_SVG_LOGO,
            "uMm": 0.0,
            "vMm": 0.0,
            "targetWidthMm": 32.0,
            "depthMm": 2.0,
        },
        {
            "id": "d-2",
            "type": "artwork",
            "faceId": face_id,
            "sourceType": "text",
            "mode": "uv_decal",
            "text": "PART-A1",
            "uMm": 20.0,
            "vMm": -10.0,
            "depthMm": 0.5,
        },
    ]

    res = replay_ops_and_export(src_step, ops, tmp_path / "out.step", tmp_path / "out.glb")
    assert res["metadata"]["volumeMm3"] < orig_vol
    assert len(res["metadata"]["uvDecals"]) == 1
    assert any(i["code"] == "artwork_uv_decal_visual_only" for i in res["metadata"]["dfmIssues"])


def test_material_swap_shared_dto_shape(tmp_path: Path) -> None:
    src_step = generate_sample_step("channel_sign_plate", tmp_path / "plate.step")
    init = ingest_step(src_step, tmp_path / "init.glb")
    part_id = init["metadata"]["parts"][0]["partId"]
    face_id = init["metadata"]["parts"][0]["planarFaces"][0]["faceId"]

    ops = [
        {"id": "ms-1", "type": "material_swap", "partId": part_id, "materialId": "anodized_black"},
        {
            "id": "ms-2",
            "type": "material_swap",
            "partId": part_id,
            "faceId": face_id,
            "materialId": "satin_brass",
            "customHex": "#d4af37",
        },
    ]
    res = replay_ops_and_export(src_step, ops, tmp_path / "out.step", tmp_path / "out.glb")
    meta = res["metadata"]
    assert meta["parts"][0]["materialId"] == "anodized_black"
    assert meta["faceMaterialOverrides"][face_id]["materialId"] == "satin_brass"
    assert meta["appliedMaterials"][f"face:{face_id}"]["customHex"] == "#d4af37"
