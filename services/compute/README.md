# services/compute

Python compute worker for SpaceCrafter Studio:

- `spc_compute/pdf_ingest.py`: pypdfium2/PDFium page thumbnails, text, fonts, colors and images, plus bounded pdfplumber table rows on explicitly selected pages. Preview-only requests do not run the table parser. Image-only scans are not OCRed. Distributions that bundle the compute runtime should include pypdfium2, PDFium and bundled third-party license notices.
- `spc_compute/cad_engine.py`: STEP upload/parsing via CadQuery/OCP, planar-face catalog extraction, replayable `ops[]` (`scale`, `material_swap`, `cutout`, `artwork`), AP214 XCAF STEP export, and per-part/per-face PBR GLB export for Three.js.
- `spc_compute/sheet_exporter.py`: OCCT hidden-line projections and annotated DXF, PDF and SVG drawings. These are not verified CNC paths or approval documents.
- `spc_compute/blender_cycles.py` & `render_worker.py`: Headless Blender Cycles raytracing pipeline with SpaceCrafter calibrated shaders, studio presets, async job queue, stdout sample progress, and content-hash caching.
- `spc_compute/dfm.py` & `materials.py`: starter CAD materials and advisory DFM checks.
- `spc_compute/server.py`: FastAPI HTTP worker consumed by `services/api`.

## Running locally

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
python -m spc_compute.server --host 127.0.0.1 --port 8100
```

Point both `COMPUTE_WORKER_URL` (PDF) and `CAD_COMPUTE_URL` (CAD and renders) at `http://127.0.0.1:8100`; see the API environment example. Keep the worker bound to a private network. Blender is a separate dependency; `/health` reports whether it is available.

For the Ubuntu-packaged Blender, install `blender` and `python3-numpy`: the glTF importer uses Blender's system Python, not the compute worker's virtual environment. Check that Blender can import NumPy with `blender --background --factory-startup --python-exit-code 1 --python-expr 'import numpy'`.

Run `pytest` in a separate terminal. PDF also supports standalone extraction through `python -m spc_compute.cli pdf-ingest --input brandbook.pdf --pages 1,2`; if `COMPUTE_WORKER_URL` is unset the API uses that CLI.
