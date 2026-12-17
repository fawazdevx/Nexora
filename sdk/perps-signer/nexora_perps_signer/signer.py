"""Execute one approved Nexora order per signer token.

The signer runs on the operator's infrastructure. It holds the Extended API key
and the sub-account's Stark key (from its own environment, never sent to
Nexora). Nexora sends it nothing but a signer token: a short-lived, one-time
HMAC authorization for a specific order that passed the agent's policy and,
where required, the operator's approval.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Callable, Mapping, Optional, Protocol

from .replay import MemoryReplayStore, ReplayStore
from .token import TokenError, check_secret, verify_token


class ExtendedClient(Protocol):
    """Places one order on Extended. See extended_client.py for the x10 adapter."""

    def place_order(self, order: Mapping[str, Any], account_index: Optional[int]) -> str:
        """Submit the order and return Extended's order id."""


Reporter = Callable[[dict], None]


@dataclass
class ExecutionResult:
    status: str  # "submitted" | "failed"
    order_id: str
    token_id: str
    external_order_id: Optional[str] = None
    error: Optional[str] = None


@dataclass
class PerpsSigner:
    secret: str
    client: ExtendedClient
    network: str = "testnet"
    # Sub-accounts this signer may trade. Empty means only orders without an
    # accountIndex (the signer's single configured account).
    account_indexes: frozenset = field(default_factory=frozenset)
    replay: ReplayStore = field(default_factory=MemoryReplayStore)
    reporter: Optional[Reporter] = None
    clock: Callable[[], float] = time.time
    allow_mainnet: bool = False

    def __post_init__(self) -> None:
        check_secret(self.secret)
        if self.network not in ("testnet", "mainnet"):
            raise ValueError("network must be testnet or mainnet")
        if self.network == "mainnet" and not self.allow_mainnet:
            raise ValueError("mainnet signing is disabled; set NEXORA_PERPS_SIGNER_ALLOW_MAINNET=true deliberately")

    def execute(self, token: str) -> ExecutionResult:
        """Verify the token, then sign and submit its order exactly once.

        Raises TokenError for any token that must not be executed. Errors from
        Extended are returned (and reported) as a failed result.
        """
        now = int(self.clock())
        payload = verify_token(token, self.secret, now)
        if payload.get("net") != self.network:
            raise TokenError("token_wrong_network", f"token is for {payload.get('net')}, this signer trades {self.network}")
        account_index = payload.get("acct")
        if account_index is not None and account_index not in self.account_indexes:
            raise TokenError("token_wrong_account", f"this signer is not configured for sub-account {account_index}")
        if account_index is None and self.account_indexes:
            raise TokenError("token_wrong_account", "token has no sub-account but this signer requires one")
        if not self.replay.claim(payload["tid"], payload["exp"], now):
            raise TokenError("token_replayed", "signer token was already used")

        try:
            external_id = self.client.place_order(payload["order"], account_index)
            result = ExecutionResult("submitted", payload["oid"], payload["tid"], external_order_id=str(external_id))
        except Exception as error:  # noqa: BLE001 - any client failure is reported, never retried
            result = ExecutionResult("failed", payload["oid"], payload["tid"], error=_short(error))
        self._report(result, now)
        return result

    def _report(self, result: ExecutionResult, now: int) -> None:
        if not self.reporter:
            return
        try:
            self.reporter({
                "tokenId": result.token_id,
                "orderId": result.order_id,
                "status": result.status,
                "externalOrderId": result.external_order_id,
                "error": result.error,
                "ts": now,
            })
        except Exception:  # noqa: BLE001 - the order is already placed; a lost report must not hide that
            pass


def _short(error: Exception) -> str:
    text = f"{type(error).__name__}: {error}"
    return text[:500]
