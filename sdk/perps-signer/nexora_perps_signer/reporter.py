"""Report execution results back to Nexora (POST /api/perps/signer/report)."""

from __future__ import annotations

import json
import urllib.request

from .token import report_signature


class HttpReporter:
    def __init__(self, api_url: str, secret: str, timeout: float = 10.0) -> None:
        self._url = api_url.rstrip("/") + "/api/perps/signer/report"
        self._secret = secret
        self._timeout = timeout

    def __call__(self, body: dict) -> None:
        data = json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            self._url,
            data=data,
            method="POST",
            headers={
                "content-type": "application/json",
                "x-nexora-signer-signature": report_signature(body, self._secret),
            },
        )
        with urllib.request.urlopen(request, timeout=self._timeout) as response:  # noqa: S310 - operator-configured URL
            response.read()
