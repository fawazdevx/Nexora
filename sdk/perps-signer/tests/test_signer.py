import json
import os
import pathlib
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

from nexora_perps_signer import MemoryReplayStore, PerpsSigner, SqliteReplayStore, TokenError
from nexora_perps_signer.server import serve

VECTORS = json.loads((pathlib.Path(__file__).parent / "vectors" / "signer-token.json").read_text())
SECRET = VECTORS["secret"]
TOKEN = VECTORS["token"]
NOW = VECTORS["verifyAt"]


class FakeClient:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    def place_order(self, order, account_index):
        self.calls.append((dict(order), account_index))
        if self.fail:
            raise RuntimeError("insufficient margin")
        return 987654


def make_signer(**overrides):
    reports = []
    options = dict(
        secret=SECRET,
        client=FakeClient(),
        network="testnet",
        account_indexes=frozenset({2}),
        replay=MemoryReplayStore(),
        reporter=reports.append,
        clock=lambda: NOW,
    )
    options.update(overrides)
    return PerpsSigner(**options), reports


class SignerTests(unittest.TestCase):
    def test_executes_the_exact_order_once_and_reports_it(self):
        signer, reports = make_signer()
        result = signer.execute(TOKEN)
        self.assertEqual(result.status, "submitted")
        self.assertEqual(result.external_order_id, "987654")
        self.assertEqual(signer.client.calls, [(VECTORS["order"], 2)])
        self.assertEqual(reports, [{
            "tokenId": VECTORS["payload"]["tid"],
            "orderId": VECTORS["payload"]["oid"],
            "status": "submitted",
            "externalOrderId": "987654",
            "error": None,
            "ts": NOW,
        }])

    def test_replayed_token_is_refused_and_not_executed_again(self):
        signer, _ = make_signer()
        signer.execute(TOKEN)
        with self.assertRaises(TokenError) as raised:
            signer.execute(TOKEN)
        self.assertEqual(raised.exception.code, "token_replayed")
        self.assertEqual(len(signer.client.calls), 1)

    def test_replay_store_survives_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "replay.sqlite3")
            first, _ = make_signer(replay=SqliteReplayStore(path))
            first.execute(TOKEN)
            second, _ = make_signer(replay=SqliteReplayStore(path))
            with self.assertRaises(TokenError) as raised:
                second.execute(TOKEN)
            self.assertEqual(raised.exception.code, "token_replayed")
            self.assertEqual(second.client.calls, [])

    def test_concurrent_executions_place_one_order(self):
        signer, _ = make_signer()
        outcomes = []

        def run():
            try:
                outcomes.append(signer.execute(TOKEN).status)
            except TokenError as error:
                outcomes.append(error.code)

        threads = [threading.Thread(target=run) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(outcomes.count("submitted"), 1)
        self.assertEqual(outcomes.count("token_replayed"), 7)
        self.assertEqual(len(signer.client.calls), 1)

    def test_wrong_network_or_account_is_refused_before_claiming(self):
        signer, _ = make_signer(network="mainnet", allow_mainnet=True)
        with self.assertRaises(TokenError) as raised:
            signer.execute(TOKEN)
        self.assertEqual(raised.exception.code, "token_wrong_network")

        signer, _ = make_signer(account_indexes=frozenset({1}))
        with self.assertRaises(TokenError) as raised:
            signer.execute(TOKEN)
        self.assertEqual(raised.exception.code, "token_wrong_account")
        self.assertEqual(signer.client.calls, [])

    def test_expired_and_tampered_tokens_are_refused(self):
        signer, _ = make_signer(clock=lambda: VECTORS["payload"]["exp"])
        with self.assertRaises(TokenError) as raised:
            signer.execute(TOKEN)
        self.assertEqual(raised.exception.code, "token_expired")
        signer, _ = make_signer()
        tampered = next(case["token"] for case in VECTORS["invalid"] if case["name"] == "tampered payload")
        with self.assertRaises(TokenError):
            signer.execute(tampered)
        self.assertEqual(signer.client.calls, [])

    def test_extended_failure_is_reported_not_raised(self):
        signer, reports = make_signer(client=FakeClient(fail=True))
        result = signer.execute(TOKEN)
        self.assertEqual(result.status, "failed")
        self.assertIn("insufficient margin", result.error)
        self.assertEqual(reports[0]["status"], "failed")

    def test_broken_reporter_does_not_hide_a_placed_order(self):
        def broken(_body):
            raise OSError("nexora unreachable")

        signer, _ = make_signer(reporter=broken)
        self.assertEqual(signer.execute(TOKEN).status, "submitted")

    def test_configuration_guards(self):
        with self.assertRaises(ValueError):
            make_signer(secret="short")
        with self.assertRaises(ValueError):
            make_signer(network="mainnet")


class ServerTests(unittest.TestCase):
    def test_execute_endpoint(self):
        signer, _ = make_signer()
        server = serve(signer, "127.0.0.1", 0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        try:
            self.assertEqual(post(base + "/execute", {"token": TOKEN}), (200, "submitted"))
            status, body = post(base + "/execute", {"token": TOKEN}, raw=True)
            self.assertEqual(status, 403)
            self.assertEqual(body["code"], "token_replayed")
            self.assertEqual(post(base + "/execute", {"nope": 1}, raw=True)[0], 400)
        finally:
            server.shutdown()
            server.server_close()


def post(url, body, raw=False):
    request = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            payload = json.loads(response.read())
            return (response.status, payload) if raw else (response.status, payload["status"])
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


if __name__ == "__main__":
    unittest.main()
