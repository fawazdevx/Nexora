import json
import pathlib
import unittest

from nexora_perps_signer.token import TokenError, canonical_json, order_hash, report_signature, verify_token

VECTORS = json.loads((pathlib.Path(__file__).parent / "vectors" / "signer-token.json").read_text())


class TokenVectorTests(unittest.TestCase):
    """The backend issuer and this verifier must agree byte for byte."""

    def test_canonical_json_and_order_hash_match_backend(self):
        self.assertEqual(canonical_json(VECTORS["order"]), VECTORS["orderCanonicalJson"])
        self.assertEqual(canonical_json(VECTORS["payload"]), VECTORS["payloadCanonicalJson"])
        self.assertEqual(order_hash(VECTORS["order"]), VECTORS["orderHash"])

    def test_valid_token_verifies_to_the_payload(self):
        payload = verify_token(VECTORS["token"], VECTORS["secret"], VECTORS["verifyAt"])
        self.assertEqual(payload, VECTORS["payload"])

    def test_invalid_tokens_fail_with_the_backend_codes(self):
        for case in VECTORS["invalid"]:
            with self.subTest(case["name"]):
                with self.assertRaises(TokenError) as raised:
                    verify_token(case["token"], VECTORS["secret"], case.get("verifyAt", VECTORS["verifyAt"]))
                self.assertEqual(raised.exception.code, case["code"])

    def test_report_signature_matches_backend(self):
        report = VECTORS["report"]
        self.assertEqual(canonical_json(report["body"]), report["canonicalJson"])
        self.assertEqual(report_signature(report["body"], VECTORS["secret"]), report["signature"])

    def test_garbage_tokens_are_malformed(self):
        for token in ["", "nxps1", "nxps1.a.b.c", "nxps1.!!!.???", "nxps1..", "nxps1.e30."]:
            with self.subTest(token):
                with self.assertRaises(TokenError):
                    verify_token(token, VECTORS["secret"], VECTORS["verifyAt"])

    def test_canonical_json_rejects_floats(self):
        with self.assertRaises(ValueError):
            canonical_json({"price": 1.5})


if __name__ == "__main__":
    unittest.main()
