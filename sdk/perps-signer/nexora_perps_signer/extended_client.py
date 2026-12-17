"""Adapter from a Nexora order to Extended's official Python SDK.

Requires ``pip install x10-python-trading-starknet`` (Python 3.10+). The SDK is
imported lazily so the token logic and tests need only the standard library.

Mapping verified against the SDK source on its ``starknet`` branch
(x10/clients/rest/rest_api_client.py, x10/models/order.py) on 2026-12-17.
NOT yet exercised against Extended testnet: run one small order on testnet
before relying on it.

Credentials come from this process's environment only and are never sent to
Nexora: X10_API_KEY, X10_PUBLIC_KEY, X10_PRIVATE_KEY, X10_VAULT_ID.
"""

from __future__ import annotations

import asyncio
import os
from decimal import Decimal
from typing import Any, Mapping, Optional


class X10ExtendedClient:
    """Places orders for one Extended account (one Stark key / vault)."""

    def __init__(self, network: str, taker_fee: Decimal, env: Optional[Mapping[str, str]] = None) -> None:
        source = os.environ if env is None else env
        missing = [name for name in ("X10_API_KEY", "X10_PUBLIC_KEY", "X10_PRIVATE_KEY", "X10_VAULT_ID") if not source.get(name)]
        if missing:
            raise ValueError(f"missing Extended credentials in the signer environment: {', '.join(missing)}")
        try:
            from x10.clients.rest import RestApiClient  # type: ignore
            from x10.config import MAINNET_CONFIG, TESTNET_CONFIG  # type: ignore
            from x10.core.stark_account import StarkPerpetualAccount  # type: ignore
        except ImportError as error:  # pragma: no cover - depends on the optional SDK
            raise RuntimeError("install Extended's SDK: pip install x10-python-trading-starknet") from error

        account = StarkPerpetualAccount(
            api_key=source["X10_API_KEY"],
            public_key=source["X10_PUBLIC_KEY"],
            private_key=source["X10_PRIVATE_KEY"],
            vault=int(source["X10_VAULT_ID"]),
        )
        self._client = RestApiClient(TESTNET_CONFIG if network == "testnet" else MAINNET_CONFIG, account)
        self._taker_fee = taker_fee

    def place_order(self, order: Mapping[str, Any], account_index: Optional[int]) -> str:
        # One signer process holds one Stark key, i.e. one Extended
        # (sub-)account; account_index was already checked by PerpsSigner.
        return asyncio.run(self._place(order))

    async def _place(self, order: Mapping[str, Any]) -> str:
        from x10.models.order import OrderSide, OrderType, TimeInForce  # type: ignore

        await self._client.account.update_leverage(order["market"], Decimal(order["leverage"]))
        placed = await self._client.place_order(
            market_name=order["market"],
            amount_of_synthetic=Decimal(order["qty"]),
            price=Decimal(order["price"]),
            side=OrderSide(order["side"]),
            taker_fee=self._taker_fee,
            order_type=OrderType(order["type"]),
            post_only=bool(order["postOnly"]),
            time_in_force=TimeInForce(order["timeInForce"]),
            external_id=order["clientOrderId"],
            reduce_only=bool(order["reduceOnly"]),
        )
        return str(placed.data.id)
