"""Verify Nexora signer tokens and sign status reports.

Mirrors backend/src/perps/extended/signer-token.ts. The shared vectors in
tests/vectors/signer-token.json prove both sides agree.

Token format: "nxps1.<payload>.<mac>", where payload is base64url(canonical
JSON) and mac is base64url(HMAC-SHA256(secret, "nxps1." + payload)).
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
from typing import Any, Mapping

TOKEN_PREFIX = "nxps1"
MIN_SECRET_LENGTH = 32
ORDER_FIELDS = (
    "market", "side", "type", "qty", "price", "leverage",
    "reduceOnly", "postOnly", "timeInForce", "clientOrderId",
)


class TokenError(Exception):
    """A token or report failed verification. ``code`` matches the backend."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def canonical_json(value: Any) -> str:
    """JSON with sorted keys and no whitespace (same bytes as the backend)."""
    _check_canonical(value)
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def order_hash(order: Mapping[str, Any]) -> str:
    return "0x" + hashlib.sha256(canonical_json(dict(order)).encode("utf-8")).hexdigest()


def check_secret(secret: str) -> None:
    if len(secret) < MIN_SECRET_LENGTH:
        raise ValueError(f"NEXORA_PERPS_SIGNER_SECRET must be at least {MIN_SECRET_LENGTH} characters")


def verify_token(token: str, secret: str, now_seconds: int) -> dict:
    """Return the token payload, or raise TokenError."""
    parts = token.strip().split(".")
    if len(parts) != 3 or parts[0] != TOKEN_PREFIX:
        raise TokenError("token_malformed", "signer token is malformed")
    signing_input = f"{parts[0]}.{parts[1]}"
    expected = _mac(secret, signing_input)
    try:
        given = _b64decode(parts[2])
    except (binascii.Error, ValueError):
        raise TokenError("token_malformed", "signer token mac is not base64url") from None
    if not hmac.compare_digest(given, expected):
        raise TokenError("token_bad_signature", "signer token signature is invalid")
    try:
        payload = json.loads(_b64decode(parts[1]).decode("utf-8"))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise TokenError("token_malformed", "signer token payload is not JSON") from None
    if not isinstance(payload, dict) or payload.get("v") != 1:
        raise TokenError("token_malformed", "unsupported signer token version")
    if not isinstance(payload.get("exp"), int) or payload["exp"] <= now_seconds:
        raise TokenError("token_expired", "signer token has expired")
    order = payload.get("order")
    if not isinstance(order, dict) or set(order) != set(ORDER_FIELDS):
        raise TokenError("token_malformed", "signer token order is malformed")
    if order_hash(order) != payload.get("oh"):
        raise TokenError("token_order_mismatch", "signer token order does not match its hash")
    return payload


def report_signature(body: Mapping[str, Any], secret: str) -> str:
    """Hex HMAC-SHA256 over "report." + canonical_json(body)."""
    return _mac(secret, "report." + canonical_json(dict(body))).hex()


def _mac(secret: str, message: str) -> bytes:
    return hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).digest()


def _b64decode(value: str) -> bytes:
    if not value or any(ch not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" for ch in value):
        raise ValueError("not base64url")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _check_canonical(value: Any) -> None:
    if value is None or isinstance(value, (bool, str)):
        return
    if isinstance(value, int):
        if abs(value) > 2**53 - 1:
            raise ValueError("canonical JSON supports safe integers only")
        return
    if isinstance(value, list):
        for item in value:
            _check_canonical(item)
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError("canonical JSON keys must be strings")
            _check_canonical(item)
        return
    raise ValueError(f"canonical JSON cannot encode {type(value).__name__}")
