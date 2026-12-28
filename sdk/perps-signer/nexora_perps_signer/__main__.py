"""Run the signer: python -m nexora_perps_signer serve | execute <token>."""

from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import asdict
from decimal import Decimal

from .extended_client import X10ExtendedClient
from .replay import SqliteReplayStore
from .reporter import HttpReporter
from .server import serve
from .signer import PerpsSigner
from .token import TokenError


def build_signer() -> PerpsSigner:
    env = os.environ
    secret = env.get("NEXORA_PERPS_SIGNER_SECRET", "")
    network = env.get("NEXORA_PERPS_NETWORK", "testnet")
    indexes = frozenset(int(item) for item in env.get("NEXORA_PERPS_ACCOUNT_INDEXES", "").split(",") if item.strip())
    api_url = env.get("NEXORA_API_URL", "")
    return PerpsSigner(
        secret=secret,
        client=X10ExtendedClient(network, Decimal(env.get("NEXORA_PERPS_TAKER_FEE", "0.0005"))),
        network=network,
        account_indexes=indexes,
        replay=SqliteReplayStore(env.get("NEXORA_PERPS_REPLAY_DB", "nexora-perps-signer.sqlite3")),
        reporter=HttpReporter(api_url, secret) if api_url else None,
        allow_mainnet=env.get("NEXORA_PERPS_SIGNER_ALLOW_MAINNET", "false").lower() == "true",
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="nexora_perps_signer")
    sub = parser.add_subparsers(dest="command", required=True)
    serve_cmd = sub.add_parser("serve")
    serve_cmd.add_argument("--host", default="127.0.0.1")
    serve_cmd.add_argument("--port", type=int, default=8787)
    exec_cmd = sub.add_parser("execute")
    exec_cmd.add_argument("token")
    args = parser.parse_args(argv)

    signer = build_signer()
    if args.command == "serve":
        server = serve(signer, args.host, args.port)
        print(f"nexora perps signer ({signer.network}) on http://{args.host}:{args.port}", file=sys.stderr)
        server.serve_forever()
        return 0
    try:
        result = signer.execute(args.token)
    except TokenError as error:
        print(json.dumps({"error": str(error), "code": error.code}))
        return 2
    print(json.dumps(asdict(result)))
    return 0 if result.status == "submitted" else 1


if __name__ == "__main__":
    sys.exit(main())
