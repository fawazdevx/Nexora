"""Minimal HTTP front for the signer: POST /execute {"token": "..."}.

Binds to 127.0.0.1 by default. A token is itself the authorization (one-time,
HMAC-signed by Nexora, valid for at most a few minutes), but keep the signer
off the public internet anyway.
"""

from __future__ import annotations

import json
from dataclasses import asdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .signer import PerpsSigner
from .token import TokenError

MAX_BODY = 16_384


def make_handler(signer: PerpsSigner):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/health":
                self._send(200, {"ok": True, "network": signer.network})
            else:
                self._send(404, {"error": "not_found"})

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/execute":
                self._send(404, {"error": "not_found"})
                return
            length = int(self.headers.get("content-length") or 0)
            if length <= 0 or length > MAX_BODY:
                self._send(400, {"error": "body required"})
                return
            try:
                token = json.loads(self.rfile.read(length)).get("token")
            except (ValueError, AttributeError):
                token = None
            if not isinstance(token, str):
                self._send(400, {"error": "token required"})
                return
            try:
                result = signer.execute(token)
            except TokenError as error:
                self._send(403, {"error": str(error), "code": error.code})
                return
            self._send(200 if result.status == "submitted" else 502, asdict(result))

        def log_message(self, format: str, *args) -> None:  # noqa: A002 - never log request bodies (tokens)
            return

        def _send(self, status: int, body: dict) -> None:
            data = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


def serve(signer: PerpsSigner, host: str = "127.0.0.1", port: int = 8787) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), make_handler(signer))
