// Deterministic shared vectors for Nexora signer tokens and signer reports.
// Run from backend/: npx tsx ../sdk/perps-signer/tests/vectors/generate_signer_token.ts
// The secret below is a public test value, never a production secret.

import {writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {canonicalJson, issueSignerToken, orderHash, reportSignature, type SignerTokenPayload} from "../../../../backend/src/perps/extended/signer-token.ts";

const secret = "nexora-perps-signer-test-vector-secret-0001";
const verifyAt = 1_700_000_030;
const order = {
  market: "BTC-USD",
  side: "BUY" as const,
  type: "LIMIT" as const,
  qty: "0.01",
  price: "65000.5",
  leverage: 3,
  reduceOnly: false,
  postOnly: true,
  timeInForce: "GTT" as const,
  clientOrderId: "vector-order-1"
};
const payload: SignerTokenPayload = {
  v: 1,
  tid: "11111111-2222-4333-8444-555555555555",
  oid: "perps_vector-1",
  aid: "agent-vector-1",
  net: "testnet",
  acct: 2,
  order,
  oh: orderHash(order),
  iat: 1_700_000_000,
  exp: 1_700_000_060
};
const token = issueSignerToken(payload, secret);
const [prefix, body, mac] = token.split(".");

const tamperedPayload = Buffer.from(canonicalJson({...payload, order: {...order, qty: "1"}})).toString("base64url");
const wrongHash = issueSignerToken({...payload, oh: `0x${"0".repeat(64)}`}, secret);
const report = {tokenId: payload.tid, orderId: payload.oid, status: "submitted", externalOrderId: "ext-123", error: null, ts: verifyAt};

const vectors = {
  description: "Shared vectors: the backend issuer (backend/src/perps/extended/signer-token.ts) and the Python signer must agree on every value.",
  secret,
  verifyAt,
  order,
  orderCanonicalJson: canonicalJson(order),
  orderHash: payload.oh,
  payload,
  payloadCanonicalJson: canonicalJson(payload),
  token,
  report: {body: report, canonicalJson: canonicalJson(report), signature: reportSignature(report, secret)},
  invalid: [
    {name: "tampered payload", token: `${prefix}.${tamperedPayload}.${mac}`, code: "token_bad_signature"},
    {name: "bad mac", token: `${prefix}.${body}.${Buffer.from("x".repeat(32)).toString("base64url")}`, code: "token_bad_signature"},
    {name: "wrong prefix", token: `nxps2.${body}.${mac}`, code: "token_malformed"},
    {name: "wrong secret", token: issueSignerToken(payload, "a-different-secret-that-is-32-chars-long"), code: "token_bad_signature"},
    {name: "expired", token, verifyAt: payload.exp, code: "token_expired"},
    {name: "order hash mismatch", token: wrongHash, code: "token_order_mismatch"}
  ]
};

const out = join(dirname(fileURLToPath(import.meta.url)), "signer-token.json");
writeFileSync(out, `${JSON.stringify(vectors, null, 2)}\n`);
console.log(`wrote ${out}`);
