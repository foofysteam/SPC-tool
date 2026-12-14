"""Tests for FastAPI compute server and headless Blender Cycles render queue."""

from __future__ import annotations

import base64
import time
from io import BytesIO
from pathlib import Path

import cadquery as cq
from fastapi.testclient import TestClient
import numpy as np
from PIL import Image
import pytest
import trimesh

from spc_compute.cad_engine import ingest_step
from spc_compute.render_worker import find_blender_bin
from spc_compute.server import app
from spc_compute.sheet_exporter import _compute_views


client = TestClient(app)


def test_compute_health_materials_and_cad_endpoints() -> None:
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["ok"] is True

    mats = client.get("/materials")
    assert mats.status_code == 200
    ids = {m["id"] for m in mats.json()["materials"]}
    assert {"brushed_aluminum", "frosted_opal_acrylic", "led_warm_3000k"}.issubset(ids)

    samples = client.get("/samples")
    assert samples.status_code == 200
    assert len(samples.json()["samples"]) >= 3

    gen = client.post("/samples/generate", json={"sampleId": "channel_sign_plate"})
    assert gen.status_code == 200
    payload = gen.json()
    step_b64 = payload["stepBase64"]
    face_id = payload["metadata"]["planarFaces"][0]["faceId"]

    rebuild = client.post(
        "/cad/rebuild",
        json={
            "sourceStepBase64": step_b64,
            "ops": [
                {
                    "id": "op-cut",
                    "type": "cutout",
                    "faceId": face_id,
                    "shape": "circle",
                    "uMm": 0.0,
                    "vMm": 0.0,
                    "diameterMm": 30.0,
                    "depthMode": "through_all",
                }
            ],
        },
    )
    assert rebuild.status_code == 200
    rebuilt = rebuild.json()
    assert rebuilt["metadata"]["volumeMm3"] < payload["metadata"]["volumeMm3"]

    sheet = client.post(
        "/cad/sheet",
        json={
            "stepBase64": rebuilt["stepBase64"],
            "appliedMaterials": rebuilt["metadata"]["appliedMaterials"],
            "options": {"format": "dxf", "sheetMode": "fabrication"},
        },
    )
    assert sheet.status_code == 200
    assert len(base64.b64decode(sheet.json()["fileBase64"])) > 500


@pytest.mark.skipif(find_blender_bin() is None, reason="Blender binary not installed")
def test_blender_cycles_render_job_and_cache(tmp_path: Path) -> None:
    gen = client.post("/samples/generate", json={"sampleId": "layered_lightbox"})
    assert gen.status_code == 200
    glb_b64 = gen.json()["glbBase64"]
    applied_mats = gen.json()["metadata"]["appliedMaterials"]

    start = client.post(
        "/render/jobs",
        json={
            "glbBase64": glb_b64,
            "appliedMaterials": applied_mats,
            "preset": "hero_three_quarter",
            "resolution": "preview",
            "samples": 8,
            "force": True,
        },
    )
    assert start.status_code == 200
    job_id = start.json()["job"]["jobId"]

    deadline = time.time() + 60.0
    job_data = start.json()["job"]
    while job_data["status"] in ("queued", "running") and time.time() < deadline:
        time.sleep(0.25)
        poll = client.get(f"/render/jobs/{job_id}")
        assert poll.status_code == 200
        job_data = poll.json()["job"]

    assert job_data["status"] == "completed", f"Render failed: {job_data}"
    assert job_data["progressPct"] == 100.0

    img_res = client.get(f"/render/jobs/{job_id}/result")
    assert img_res.status_code == 200
    assert img_res.headers["content-type"] == "image/png"
    out_png = tmp_path / "render.png"
    out_png.write_bytes(img_res.content)
    with Image.open(out_png) as im:
        assert im.size == (960, 540)

    # Identical request hits content-hash cache immediately
    cached = client.post(
        "/render/jobs",
        json={
            "glbBase64": glb_b64,
            "appliedMaterials": applied_mats,
            "preset": "hero_three_quarter",
            "resolution": "preview",
            "samples": 8,
            "force": False,
        },
    )
    assert cached.status_code == 200
    assert cached.json()["job"]["status"] == "completed"
    assert cached.json()["job"]["cached"] is True


@pytest.mark.skipif(find_blender_bin() is None, reason="Blender binary not installed")
def test_cycles_agrees_with_asymmetric_step_front_and_up(tmp_path: Path) -> None:
    # An off-origin XZ sign with an upper-left corner missing, and ONLY its
    # -Y face red. A swapped axis, a rear view or a mirror cannot look the same.
    outline = [(0, 0), (360, 0), (360, 220), (120, 220), (120, 140), (0, 140)]
    shape = cq.Workplane("XZ", origin=(90, 45, 72)).polyline(outline).close().extrude(9)
    step, glb = tmp_path / "notched.step", tmp_path / "notched.glb"
    cq.exporters.export(shape, str(step))
    meta = ingest_step(step, glb)["metadata"]
    assert meta["bbox"]["size"] == pytest.approx([360, 9, 220])
    scene = trimesh.load_scene(glb)
    assert scene.extents * 1000 == pytest.approx(meta["bbox"]["size"], abs=0.001)
    front = _compute_views(shape.val().wrapped, include_iso=False)["front"]
    assert (front.width, front.height) == pytest.approx((360, 220))
    corners = {(round(x), round(y)) for line in front.visible_polylines for x, y in line}
    assert corners == set(outline)
    face = next(f for f in meta["planarFaces"] if f["normal"][1] < -0.999)
    materials = {**meta["appliedMaterials"], f"face:{face['faceId']}": {
        "materialId": "paint_pu_custom", "customHex": "#ec1414",
    }}
    for preset in ("front_ortho", "hero_three_quarter"):
        response = client.post("/render/jobs", json={
            "glbBase64": base64.b64encode(glb.read_bytes()).decode(),
            "appliedMaterials": materials, "preset": preset,
            "width": 480, "height": 270, "samples": 6, "force": True,
        })
        assert response.status_code == 200
        job = response.json()["job"]
        path = f"/render/jobs/{job['jobId']}"
        deadline = time.monotonic() + 60
        while job["status"] in ("queued", "running") and time.monotonic() < deadline:
            time.sleep(0.2)
            job = client.get(path).json()["job"]
        assert job["status"] == "completed", job
        png = client.get(f"{path}/result").content
        (tmp_path / f"{preset}.png").write_bytes(png)
        rgb = np.asarray(Image.open(BytesIO(png)).convert("RGB"), dtype=float)
        r, g, b = rgb.transpose(2, 0, 1)
        # Use the directly lit face, not the dim red reflection on the floor.
        red = (r > 200) & (r > 1.3 * g) & (r > 1.3 * b)
        assert red.mean() > 0.09, f"{preset}: front face not visible"
        # Ignore isolated samples from the studio floor and indirect lighting.
        ys = np.flatnonzero(red.mean(axis=1) > 0.06)
        xs = np.flatnonzero(red.mean(axis=0) > 0.06)
        assert 0 < xs[0] < xs[-1] < red.shape[1] - 1
        assert 0 < ys[0] < ys[-1] < red.shape[0] - 1
        if preset == "front_ortho":
            assert len(xs) / len(ys) == pytest.approx(front.width / front.height, rel=0.025)
            for x, z in [(60, 180), (300, 180), (60, 40), (300, 40)]:
                px = xs[0] + round(len(xs) * x / front.width)
                py = ys[-1] - round(len(ys) * z / front.height)
                filled = red[py - 4:py + 5, px - 4:px + 5].mean() > 0.5
                assert filled == ((x, z) != (60, 180))
