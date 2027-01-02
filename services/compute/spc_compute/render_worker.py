"""Async Blender Cycles job queue with content-hash caching and stdout progress parsing."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .materials import list_materials


SAMPLE_RE = re.compile(r"Sample\s+(\d+)/(\d+)")

RESOLUTION_PRESETS: dict[str, tuple[int, int]] = {
    "preview": (960, 540),
    "2k": (2048, 1152),
    "4k": (3840, 2160),
}


def find_blender_bin() -> str | None:
    return shutil.which("blender")


@dataclass
class RenderJob:
    job_id: str
    cache_key: str
    preset: str
    resolution: str
    width: int
    height: int
    samples: int
    status: str = "queued"  # queued | running | completed | failed | cancelled
    progress_pct: float = 0.0
    stage: str = "queued"
    current_sample: int = 0
    total_samples: int = 0
    cached: bool = False
    output_path: Path | None = None
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    completed_at: float | None = None
    _process: subprocess.Popen[str] | None = field(default=None, repr=False)
    _cancel_requested: bool = field(default=False, repr=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "jobId": self.job_id,
            "cacheKey": self.cache_key,
            "preset": self.preset,
            "resolution": self.resolution,
            "width": self.width,
            "height": self.height,
            "samples": self.samples,
            "status": self.status,
            "progressPct": round(self.progress_pct, 1),
            "stage": self.stage,
            "currentSample": self.current_sample,
            "totalSamples": self.total_samples,
            "cached": self.cached,
            "hasOutput": self.output_path is not None and self.output_path.exists(),
            "error": self.error,
        }


class RenderJobManager:
    def __init__(self, work_dir: Path) -> None:
        self.work_dir = work_dir
        self.work_dir.mkdir(parents=True, exist_ok=True)
        self.cache_dir = self.work_dir / "render_cache"
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._jobs: dict[str, RenderJob] = {}
        self._lock = threading.Lock()

    def _compute_cache_key(
        self,
        glb_path: Path,
        applied_materials: dict[str, Any],
        preset: str,
        width: int,
        height: int,
        samples: int,
        backdrop_color: str,
    ) -> str:
        h = hashlib.sha256()
        # Changes to axis conversion, framing or shading invalidate older PNGs
        # even when the STEP, tessellation and camera preset are identical.
        h.update(Path(__file__).with_name("blender_cycles.py").read_bytes())
        h.update(glb_path.read_bytes())
        h.update(
            json.dumps(
                {
                    "appliedMaterials": applied_materials,
                    "preset": preset,
                    "width": width,
                    "height": height,
                    "samples": samples,
                    "backdropColor": backdrop_color,
                },
                sort_keys=True,
            ).encode("utf-8")
        )
        return h.hexdigest()[:24]

    def submit_job(
        self,
        glb_path: Path,
        applied_materials: dict[str, Any],
        preset: str = "hero_three_quarter",
        resolution: str = "preview",
        samples: int = 32,
        backdrop_color: str = "#14171e",
        force: bool = False,
        width: int | None = None,
        height: int | None = None,
    ) -> RenderJob:
        blender_bin = find_blender_bin()
        if not blender_bin:
            raise RuntimeError("Blender binary not found on PATH")

        preset_w, preset_h = RESOLUTION_PRESETS.get(resolution, RESOLUTION_PRESETS["preview"])
        eff_w = int(width) if width else preset_w
        eff_h = int(height) if height else preset_h

        cache_key = self._compute_cache_key(
            glb_path, applied_materials, preset, eff_w, eff_h, samples, backdrop_color
        )
        cached_png = self.cache_dir / f"{cache_key}.png"
        job_id = str(uuid.uuid4())

        if cached_png.exists() and not force:
            job = RenderJob(
                job_id=job_id,
                cache_key=cache_key,
                preset=preset,
                resolution=resolution,
                width=eff_w,
                height=eff_h,
                samples=samples,
                status="completed",
                progress_pct=100.0,
                stage="cached",
                current_sample=samples,
                total_samples=samples,
                cached=True,
                output_path=cached_png,
                started_at=time.time(),
                completed_at=time.time(),
            )
            with self._lock:
                self._jobs[job_id] = job
            return job

        job = RenderJob(
            job_id=job_id,
            cache_key=cache_key,
            preset=preset,
            resolution=resolution,
            width=eff_w,
            height=eff_h,
            samples=samples,
            total_samples=samples,
            output_path=cached_png,
        )
        with self._lock:
            self._jobs[job_id] = job

        t = threading.Thread(
            target=self._run_job,
            args=(job, blender_bin, glb_path, applied_materials, backdrop_color),
            daemon=True,
        )
        t.start()
        return job

    def _run_job(
        self,
        job: RenderJob,
        blender_bin: str,
        glb_path: Path,
        applied_materials: dict[str, Any],
        backdrop_color: str,
    ) -> None:
        job.started_at = time.time()
        job.status = "running"
        job.stage = "importing_scene"
        job.progress_pct = 5.0

        width, height = job.width, job.height
        cfg_path = self.work_dir / f"render_cfg_{job.job_id}.json"
        tmp_png = self.cache_dir / f"{job.cache_key}.{job.job_id}.tmp.png"
        materials_catalog = {m["id"]: m for m in list_materials()}
        cfg_path.write_text(
            json.dumps(
                {
                    "glbPath": str(glb_path),
                    "outputPath": str(tmp_png),
                    "preset": job.preset,
                    "width": width,
                    "height": height,
                    "samples": job.samples,
                    "backdropColor": backdrop_color,
                    "appliedMaterials": applied_materials,
                    "materialsCatalog": materials_catalog,
                }
            ),
            encoding="utf-8",
        )

        script_path = Path(__file__).parent / "blender_cycles.py"
        cmd = [
            blender_bin,
            "-b",
            "--factory-startup",
            "--python",
            str(script_path),
            "--",
            "--config",
            str(cfg_path),
        ]

        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            job._process = proc
            last_lines: list[str] = []
            assert proc.stdout is not None
            for line in proc.stdout:
                line = line.strip()
                if line:
                    last_lines.append(line)
                    if len(last_lines) > 25:
                        last_lines.pop(0)
                if job._cancel_requested:
                    proc.terminate()
                    break
                if "Updating Scene BVH" in line or "Updating Lights" in line:
                    job.stage = "building_shaders"
                    job.progress_pct = max(job.progress_pct, 12.0)
                m = SAMPLE_RE.search(line)
                if m:
                    cur = int(m.group(1))
                    tot = max(1, int(m.group(2)))
                    job.stage = "rendering"
                    job.current_sample = cur
                    job.total_samples = tot
                    job.progress_pct = max(job.progress_pct, 15.0 + 80.0 * (cur / tot))
                elif "Finished" in line:
                    job.stage = "saving"
                    job.progress_pct = 96.0

            ret = proc.wait()
            if job._cancel_requested:
                job.status = "cancelled"
                job.stage = "cancelled"
                job.completed_at = time.time()
                return
            if ret != 0 or not tmp_png.exists():
                job.status = "failed"
                job.stage = "failed"
                job.error = f"Blender exited with code {ret}: {' | '.join(last_lines[-6:])}"
                job.completed_at = time.time()
                return

            tmp_png.replace(job.output_path)  # atomic move to cache key
            job.status = "completed"
            job.stage = "completed"
            job.progress_pct = 100.0
            job.current_sample = job.samples
            job.completed_at = time.time()
        except Exception as exc:
            job.status = "failed"
            job.stage = "failed"
            job.error = str(exc)
            job.completed_at = time.time()
        finally:
            cfg_path.unlink(missing_ok=True)
            tmp_png.unlink(missing_ok=True)

    def get_job(self, job_id: str) -> RenderJob | None:
        with self._lock:
            return self._jobs.get(job_id)

    def cancel_job(self, job_id: str) -> RenderJob | None:
        with self._lock:
            job = self._jobs.get(job_id)
        if not job:
            return None
        if job.status in ("queued", "running"):
            job._cancel_requested = True
            if job._process and job._process.poll() is None:
                job._process.terminate()
            job.status = "cancelled"
            job.stage = "cancelled"
            job.completed_at = time.time()
        return job
