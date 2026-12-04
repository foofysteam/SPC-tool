# services/compute

Python CAD, 2D orthographic sheet, and Blender Cycles workers for SpaceCrafter Studio:

- `spc_compute/cad_engine.py`: STEP upload/parsing via CadQuery/OCP, planar-face catalog extraction, replayable `ops[]` (`scale`, `material_swap`, `cutout`, `artwork`), AP214 XCAF STEP export, and per-part/per-face PBR GLB export for Three.js.
- `spc_compute/sheet_exporter.py`: Deterministic OCCT HLR hidden-line projection to 2D orthographic Permit & Fabrication sheets (`DXF` 1:1 with real `DIMENSION` entities, `PDF`, `SVG`).
- `spc_compute/blender_cycles.py` & `render_worker.py`: Headless Blender Cycles raytracing pipeline with SpaceCrafter calibrated shaders, studio presets, async job queue, stdout sample progress, and content-hash caching.
- `spc_compute/dfm.py` & `materials.py`: SpaceCrafter Shop-Floor Knowledge Base material profiles and DFM validation rules.
- `spc_compute/server.py`: FastAPI HTTP worker consumed by `services/api`.

## Running locally

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
uvicorn spc_compute.server:app --host 127.0.0.1 --port 8100
pytest
```
