"""Tests for FastAPI compute server and headless Blender Cycles render queue."""

from __future__ import annotations

import base64
import time
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image
import pytest

from spc_compute.render_worker import find_blender_bin
from spc_compute.server import app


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
