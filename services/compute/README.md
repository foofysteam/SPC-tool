# services/compute

Python compute workers for SpaceCrafter Image Studio.

## Implemented Workers

- `pdf-ingest` (`spc_compute.pdf_ingest`): Uses **PyMuPDF (`pymupdf`)** to render page thumbnails, extract embedded fonts, vector/text hex color swatches, text content, and embedded raster images from brand books and elevation PDFs.

## Running Locally

```bash
pip install -e ".[dev]"
pytest
```

### CLI mode (used automatically by `services/api` when `COMPUTE_WORKER_URL` is unset)

```bash
python3 -m spc_compute.cli pdf-ingest --input brandbook.pdf --pages 1,2
```

### HTTP Worker mode (for remote / container / Modal deployment)

```bash
python3 -m spc_compute.server --host 127.0.0.1 --port 8100
```

Point `services/api` to it via `COMPUTE_WORKER_URL=http://127.0.0.1:8100`.
