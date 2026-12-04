"""Lightweight HTTP compute worker server for SpaceCrafter."""

from __future__ import annotations

import argparse
import base64
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .pdf_ingest import inspect_and_extract_pdf


class ComputeHandler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._send_json(200, {"ok": True, "workers": ["pdf-ingest"]})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/jobs/pdf-ingest":
            self._send_json(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            pdf_b64 = body.get("pdfBase64")
            if not isinstance(pdf_b64, str) or not pdf_b64:
                self._send_json(400, {"error": "pdfBase64 is required"})
                return
            pdf_bytes = base64.b64decode(pdf_b64)
            selected_pages = body.get("selectedPages")
            result = inspect_and_extract_pdf(pdf_bytes, selected_pages=selected_pages)
            self._send_json(200, result)
        except Exception as exc:
            self._send_json(400, {"error": str(exc)})

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


def main() -> None:
    parser = argparse.ArgumentParser(prog="spc-compute-server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8100)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), ComputeHandler)
    print(f"spc-compute listening on http://{args.host}:{args.port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
