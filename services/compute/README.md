# services/compute (placeholder)

Python compute workers land here in later phases (see the plan, sections 3 and 6):

- `pdf-ingest`: PyMuPDF page thumbnails, text/swatch/vector extraction
- `cad-ops`: CadQuery/OCP STEP ingest, replayable `ops[]`, GLB + STEP export
- `cycles-render`: headless Blender Cycles studio renders
- `ai-gen`: image-model calls behind the model router

Nothing is implemented yet and nothing in the workspace depends on this folder.
Workers will consume jobs from Redis/BullMQ queues owned by `services/api` and run on Modal
(or equivalent) rather than inside this repo's dev stack.
