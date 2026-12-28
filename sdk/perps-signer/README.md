# Nexora perps signer

Runs on **your** machine. It holds your Extended API key and Stark key and places orders on [Extended](https://docs.extended.exchange/) only when Nexora hands it a valid **signer token**: a one-time, short-lived authorization for one order that passed your agent's trading policy and, if required, your approval.

Nexora never receives your Extended keys. Design: [`docs/perps-agent-trading.md`](../../docs/perps-agent-trading.md).

## Install

```bash
cd sdk/perps-signer
python3 -m venv .venv && . .venv/bin/activate
pip install -e '.[extended]'   # pulls Extended's SDK: x10-python-trading-starknet (Python 3.10+)
```

The token verification, replay store and server use only the Python standard library; the `extended` extra is needed to actually place orders.

## Configure (environment of the signer process only)

| Variable | Required | Meaning |
|---|---|---|
| `NEXORA_PERPS_SIGNER_SECRET` | yes | Same value as the Nexora backend's. At least 32 characters. |
| `NEXORA_PERPS_NETWORK` | no | `testnet` (default) or `mainnet`. |
| `NEXORA_PERPS_SIGNER_ALLOW_MAINNET` | no | Must be `true` to run with `mainnet`. |
| `NEXORA_PERPS_ACCOUNT_INDEXES` | no | Comma-separated Extended sub-account indexes this signer serves. Empty: only orders whose policy has no sub-account index. |
| `NEXORA_API_URL` | no | Nexora API base URL, for result reports. |
| `NEXORA_PERPS_REPLAY_DB` | no | SQLite file of used tokens (default `nexora-perps-signer.sqlite3`). |
| `NEXORA_PERPS_TAKER_FEE` | no | Max taker fee committed in each order (default `0.0005`). Check Extended's fee schedule. |
| `X10_API_KEY`, `X10_PUBLIC_KEY`, `X10_PRIVATE_KEY`, `X10_VAULT_ID` | yes | Your Extended sub-account credentials. Never give these to Nexora. |

Use a separate Extended sub-account per agent and a separate signer per sub-account.

## Run

```bash
python -m nexora_perps_signer serve --port 8787      # POST /execute {"token": "..."}; binds 127.0.0.1
python -m nexora_perps_signer execute '<token>'      # one-off
```

The `/perps` page shows the `execute` command for an approved order. An agent can fetch its own token (`POST /api/agents/:id/perps/orders/:orderId/signer-token` signed with its agent key) and post it to `/execute`.

## Guarantees

- The token MAC, expiry and order hash are checked before anything else.
- Wrong network or sub-account: refused.
- Each token executes at most once, also across restarts and concurrent calls.
- Extended errors are reported as `failed`, never retried.
- Request bodies (tokens) are never logged.

## Tests

```bash
python3 -m unittest discover -s tests
```

`tests/vectors/signer-token.json` is generated from the backend code (`cd backend && npx tsx ../sdk/perps-signer/tests/vectors/generate_signer_token.ts`) and checked by both the Python and the backend test suites.

## Not verified

The Extended adapter (`nexora_perps_signer/extended_client.py`) follows the x10 SDK source (`starknet` branch) but has not placed a real order yet. Try one small testnet order first.
