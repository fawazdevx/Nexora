import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {encodeAbiParameters, hashStruct, keccak256, recoverTypedDataAddress} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {
  AGENT_REGISTRATION_TYPES,
  createSpendEnvelope,
  encodeEnvelopeHeader,
  ENVELOPE_MAX_TTL_SECONDS,
  hashMandate,
  hashSpendEnvelope,
  MANDATE_TYPES,
  NEXORA_AGENT_DOMAIN,
  nexoraX402,
  parseEnvelopeHeader,
  requestHashForPayment,
  signSpendEnvelope,
  SPEND_ENVELOPE_TYPES,
  verifySpendEnvelope,
  withNexoraX402
} from "../dist/index.js";

// Shared with backend/test/spend-envelope-vectors.test.ts: the SDK signer and
// the backend verifier must agree on every hash and signature byte for byte.
const vectors = JSON.parse(readFileSync(new URL("./vectors/spend-envelope.json", import.meta.url), "utf8"));
const crypto = {hashStruct, keccak256, encodeAbiParameters, recoverTypedDataAddress};
const agent = privateKeyToAccount(vectors.keys.agent.privateKey);
const at = (seconds) => new Date(seconds * 1000);

test("vectors: SDK domain and type definitions match the shared vectors", () => {
  assert.deepEqual(NEXORA_AGENT_DOMAIN, vectors.domain);
  assert.deepEqual(AGENT_REGISTRATION_TYPES.AgentRegistration, vectors.types.AgentRegistration);
  assert.deepEqual(MANDATE_TYPES.Mandate, vectors.types.Mandate);
  assert.deepEqual(SPEND_ENVELOPE_TYPES.SpendEnvelope, vectors.types.SpendEnvelope);
});

test("vectors: SDK hashes match the shared mandate and envelope hashes", () => {
  assert.equal(hashMandate(vectors.mandate.message, crypto), vectors.mandate.structHash);
  assert.equal(hashSpendEnvelope(vectors.envelope.message, crypto), vectors.envelope.structHash);
});

test("vectors: SDK signer reproduces the agent's envelope signature exactly", async () => {
  const signed = await signSpendEnvelope(vectors.envelope.message, agent);
  assert.equal(signed.signature, vectors.envelope.signature);
  assert.equal(encodeEnvelopeHeader(signed), vectors.envelope.header);
  assert.deepEqual(parseEnvelopeHeader(vectors.envelope.header), {envelope: vectors.envelope.message, signature: vectors.envelope.signature});
});

test("vectors: SDK builds the same envelope from createSpendEnvelope", () => {
  const message = vectors.envelope.message;
  const created = createSpendEnvelope({
    ...message,
    ttlSeconds: message.expiresAt - vectors.verifyAt,
    now: at(vectors.verifyAt)
  });
  assert.deepEqual(created, message);
});

test("vectors: facilitator requestHash binding matches", () => {
  const {resource, authorizationNonce, requestHash} = vectors.facilitatorRequestHash;
  assert.equal(requestHashForPayment({resource, authorizationNonce}, crypto), requestHash);
});

test("vectors: the valid envelope verifies against the agent key", async () => {
  const result = await verifySpendEnvelope(
    {envelope: vectors.envelope.message, signature: vectors.envelope.signature},
    {agentKey: vectors.keys.agent.address, expected: vectors.envelope.message, now: at(vectors.verifyAt)},
    crypto
  );
  assert.deepEqual(result, {valid: true, signer: vectors.keys.agent.address});
});

for (const item of vectors.invalid) {
  test(`vectors: rejects ${item.name}`, async () => {
    const result = await verifySpendEnvelope(
      {envelope: item.envelope, signature: item.signature},
      {agentKey: vectors.keys.agent.address, now: at(item.verifyAt ?? vectors.verifyAt)},
      crypto
    );
    assert.deepEqual(result, {valid: false, reason: item.reason});
  });
}

test("verify reports which payment field does not match", async () => {
  const signed = {envelope: vectors.envelope.message, signature: vectors.envelope.signature};
  const options = {agentKey: vectors.keys.agent.address, now: at(vectors.verifyAt)};
  for (const [field, value, reason] of [
    ["amountAtomic", "20000", "envelope_mismatch:amountAtomic"],
    ["recipient", "0x4444444444444444444444444444444444444444", "envelope_mismatch:recipient"],
    ["chainId", 84532, "envelope_mismatch:chainId"],
    ["serviceId", "svc-other", "envelope_mismatch:serviceId"]
  ]) {
    assert.deepEqual(await verifySpendEnvelope(signed, {...options, expected: {[field]: value}}, crypto), {valid: false, reason});
  }
});

test("createSpendEnvelope refuses a TTL over 10 minutes and fills a random nonce", () => {
  const base = {...vectors.envelope.message};
  delete base.nonce;
  assert.throws(() => createSpendEnvelope({...base, ttlSeconds: ENVELOPE_MAX_TTL_SECONDS + 1}), /ttlSeconds/);
  const first = createSpendEnvelope(base);
  const second = createSpendEnvelope(base);
  assert.match(first.nonce, /^0x[0-9a-f]{64}$/);
  assert.notEqual(first.nonce, second.nonce);
});

const config = {
  facilitatorUrl: "https://facilitator.example",
  payTo: "0x1111111111111111111111111111111111111111",
  asset: "0x2222222222222222222222222222222222222222",
  price: "0.05",
  network: "base-sepolia",
  requireEnvelope: true
};
const payment = {x402Version: 2, scheme: "exact", network: "eip155:84532", payload: {authorization: {nonce: "0x1"}}};
const paymentHeader = Buffer.from(JSON.stringify(payment)).toString("base64");

test("Next middleware with requireEnvelope returns envelope_required without calling the facilitator", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({});
  };
  try {
    const route = withNexoraX402(config, async () => Response.json({ok: true}));
    const response = await route(new Request("https://seller.example/paid", {headers: {"payment-signature": paymentHeader}}));
    assert.equal(response.status, 402);
    assert.equal((await response.json()).error, "envelope_required");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("middleware forwards X-Nexora-Envelope to verify and settle and advertises requireEnvelope", async () => {
  const originalFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({isValid: true, success: true, transaction: "0xabc"});
  };
  try {
    const route = withNexoraX402(config, async () => Response.json({ok: true}));
    const response = await route(new Request("https://seller.example/paid", {
      headers: {"payment-signature": paymentHeader, "x-nexora-envelope": vectors.envelope.header}
    }));
    assert.equal(response.status, 200);
    assert.equal(bodies.length, 2);
    for (const body of bodies) {
      assert.equal(body.envelope, vectors.envelope.header);
      assert.equal(body.paymentRequirements.extra.requireEnvelope, true);
    }

    bodies.length = 0;
    const middleware = nexoraX402(config);
    let nextCalled = false;
    const res = {status() { return this; }, set() { return this; }, json(value) { return value; }};
    await middleware({headers: {"payment-signature": paymentHeader, "x-nexora-envelope": vectors.envelope.header}, url: "/paid"}, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.deepEqual(bodies.map((body) => body.envelope), [vectors.envelope.header, vectors.envelope.header]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
