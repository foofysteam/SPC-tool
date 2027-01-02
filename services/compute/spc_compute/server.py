"""HTTP worker for PDF intake, CAD, orthographic sheets, and Cycles."""

from __future__ import annotations

import argparse
import base64
import binascii
import os
import tempfile
import uuid
from pathlib import Path
from typing import Any

import cadquery as cq
from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .cad_engine import ingest_step, load_step_parts, replay_ops_and_export
from .materials import list_materials
from .pdf_ingest import inspect_and_extract_pdf
from .render_worker import RenderJobManager, find_blender_bin
from .samples import SAMPLE_CATALOG, generate_sample_step
from .sheet_exporter import generate_orthographic_sheet


WORK_ROOT = Path(os.environ.get("SPC_COMPUTE_DATA_DIR", Path.cwd() / ".data"))
WORK_ROOT.mkdir(parents=True, exist_ok=True)
RENDER_MANAGER = RenderJobManager(WORK_ROOT / "renders")

app = FastAPI(title="SpaceCrafter Compute Worker", version="0.1.0")


class PdfIngestRequest(BaseModel):
    pdfBase64: str = Field(min_length=1)
    selectedPages: list[int] | None = None


class IngestRequest(BaseModel):
    filename: str
    stepBase64: str


class SampleRequest(BaseModel):
    sampleId: str


class RebuildRequest(BaseModel):
    sourceStepBase64: str
    ops: list[dict[str, Any]] = Field(default_factory=list)


class SheetRequest(BaseModel):
    stepBase64: str
    appliedMaterials: dict[str, dict[str, Any]] = Field(default_factory=dict)
    options: dict[str, Any] = Field(default_factory=dict)


class RenderJobRequest(BaseModel):
    glbBase64: str
    appliedMaterials: dict[str, dict[str, Any]] = Field(default_factory=dict)
    preset: str = "hero_three_quarter"
    resolution: str = "preview"
    width: int | None = Field(default=None, ge=160, le=3840)
    height: int | None = Field(default=None, ge=120, le=2160)
    samples: int = Field(default=24, ge=4, le=256)
    backdropColor: str = "#14171e"
    force: bool = False


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "workers": ["pdf-ingest", "cad", "sheet", "render"],
        "cadquery": cq.__version__,
        "blenderAvailable": find_blender_bin() is not None,
    }


@app.post("/jobs/pdf-ingest")
def api_ingest_pdf(req: PdfIngestRequest) -> dict[str, Any]:
    try:
        pdf_bytes = base64.b64decode(req.pdfBase64, validate=True)
    except binascii.Error as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 PDF payload") from exc
    try:
        return inspect_and_extract_pdf(pdf_bytes, selected_pages=req.selectedPages)
    except (RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Could not read the PDF or the selected pages") from exc


@app.get("/materials")
def get_materials() -> dict[str, Any]:
    return {"materials": list_materials()}


@app.get("/samples")
def get_samples() -> dict[str, Any]:
    return {"samples": SAMPLE_CATALOG}


@app.post("/samples/generate")
def create_sample_step(req: SampleRequest) -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        step_path = tmp_dir / f"{req.sampleId}.step"
        glb_path = tmp_dir / f"{req.sampleId}.glb"
        try:
            generate_sample_step(req.sampleId, step_path)
            res = ingest_step(step_path, glb_path)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {
            "filename": f"{req.sampleId}.step",
            "stepBase64": base64.b64encode(step_path.read_bytes()).decode("ascii"),
            "glbBase64": base64.b64encode(glb_path.read_bytes()).decode("ascii"),
            "sourceSha256": res["sourceSha256"],
            "metadata": res["metadata"],
        }


@app.post("/cad/ingest")
def api_ingest_step(req: IngestRequest) -> dict[str, Any]:
    try:
        raw_bytes = base64.b64decode(req.stepBase64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 STEP payload") from exc

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        safe_name = Path(req.filename).name or "model.step"
        step_path = tmp_dir / safe_name
        glb_path = tmp_dir / "preview.glb"
        step_path.write_bytes(raw_bytes)
        try:
            res = ingest_step(step_path, glb_path)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"STEP parse failed: {exc}") from exc
        return {
            "sourceSha256": res["sourceSha256"],
            "metadata": res["metadata"],
            "glbBase64": base64.b64encode(glb_path.read_bytes()).decode("ascii"),
        }


@app.post("/cad/rebuild")
def api_rebuild_cad(req: RebuildRequest) -> dict[str, Any]:
    try:
        raw_bytes = base64.b64decode(req.sourceStepBase64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 STEP payload") from exc

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        src_path = tmp_dir / "source.step"
        out_step = tmp_dir / "modified.step"
        out_glb = tmp_dir / "modified.glb"
        src_path.write_bytes(raw_bytes)
        try:
            res = replay_ops_and_export(src_path, req.ops, out_step, out_glb)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"CAD rebuild failed: {exc}") from exc
        return {
            "sourceSha256": res["sourceSha256"],
            "metadata": res["metadata"],
            "stepBase64": base64.b64encode(out_step.read_bytes()).decode("ascii"),
            "glbBase64": base64.b64encode(out_glb.read_bytes()).decode("ascii"),
        }


@app.post("/cad/sheet")
def api_export_sheet(req: SheetRequest) -> dict[str, Any]:
    try:
        raw_bytes = base64.b64decode(req.stepBase64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 STEP payload") from exc

    fmt = str(req.options.get("format") or "svg").lower()
    if fmt not in ("dxf", "pdf", "svg"):
        raise HTTPException(status_code=400, detail=f"Unsupported sheet format: {fmt}")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        step_path = tmp_dir / "model.step"
        out_path = tmp_dir / f"sheet.{fmt}"
        step_path.write_bytes(raw_bytes)
        try:
            meta = generate_orthographic_sheet(
                step_path=step_path,
                options=req.options,
                output_path=out_path,
                applied_materials=req.appliedMaterials,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Sheet export failed: {exc}") from exc
        return {
            "format": fmt,
            "fileBase64": base64.b64encode(out_path.read_bytes()).decode("ascii"),
            "meta": meta,
        }


@app.post("/render/jobs")
def api_create_render_job(req: RenderJobRequest) -> dict[str, Any]:
    try:
        glb_bytes = base64.b64decode(req.glbBase64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 GLB payload") from exc

    inputs_dir = WORK_ROOT / "render_inputs"
    inputs_dir.mkdir(parents=True, exist_ok=True)
    glb_path = inputs_dir / f"{uuid.uuid4()}.glb"
    glb_path.write_bytes(glb_bytes)

    try:
        job = RENDER_MANAGER.submit_job(
            glb_path=glb_path,
            applied_materials=req.appliedMaterials,
            preset=req.preset,
            resolution=req.resolution,
            width=req.width,
            height=req.height,
            samples=req.samples,
            backdrop_color=req.backdropColor,
            force=req.force,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {"job": job.to_dict()}


@app.get("/render/jobs/{job_id}")
def api_get_render_job(job_id: str) -> dict[str, Any]:
    job = RENDER_MANAGER.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Render job not found")
    return {"job": job.to_dict()}


@app.post("/render/jobs/{job_id}/cancel")
def api_cancel_render_job(job_id: str) -> dict[str, Any]:
    job = RENDER_MANAGER.cancel_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Render job not found")
    return {"job": job.to_dict()}


@app.get("/render/jobs/{job_id}/result")
def api_get_render_result(job_id: str) -> Response:
    job = RENDER_MANAGER.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Render job not found")
    if job.status != "completed" or not job.output_path or not job.output_path.exists():
        raise HTTPException(status_code=409, detail=f"Render job is {job.status}")
    return FileResponse(job.output_path, media_type="image/png", filename=f"render-{job_id}.png")


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(prog="spc-compute-server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8100)
    args = parser.parse_args()
    uvicorn.run(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
