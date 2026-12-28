import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

// The backend verifier against the shared vectors in
// sdk/x402/test/vectors/spend-envelope.json (also loaded by the SDK tests), so
// the SDK signer and the backend verifier agree byte for byte.

type Vectors = {
  domain: {name: string; version: string};
  types: Record<string, Array<{name: string; type: string}>>;
  keys: {operator: {address: string}; agent: {address: string}};
  verifyAt: number;
  registration: {message: {agentId: string; agentKey: string; expiresAt: number; nonce: string}; signature: string};
  mandate: {message: import("../src/store.js").AgentMandateMessage; structHash: string; signature: string};
  envelope: {message: import("../src/x402/spend-envelope.js").SpendEnvelopeMessage; structHash: string; signature: string; header: string};
  facilitatorRequestHash: {resource: string; authorizationNonce: string; requestHash: string};
  invalid: Array<{name: string; envelope: import("../src/x402/spend-envelope.js").SpendEnvelopeMessage; signature: string; verifyAt?: number; reason: string}>;
};

let tempDir = "";
let vectors: Vectors;
let store: typeof import("../src/store.js");
let envelopes: typeof import("../src/x402/spend-envelope.js");

test.before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "nexora-spend-envelope-vectors-"));
  process.env.DATABASE_URL = "";
  process.env.NEXORA_STORE_PATH = join(tempDir, "store.json");
  vectors = JSON.parse(await readFile(new URL("../../sdk/x402/test/vectors/spend-envelope.json", import.meta.url), "utf8"));
  store = await import("../src/store.js");
  envelopes = await import("../src/x402/spend-envelope.js");
});

test.beforeEach(async () => {
  const mandate = vectors.mandate;
  await store.updateStore((state) => {
    state.agents = [{
      id: mandate.message.agentId,
      walletKind: "circle_developer",
      operatorAddress: vectors.keys.operator.address,
      arcName: null,
      address: null,
      circleWalletStatus: "ready",
      createdAt: new Date().toISOString(),
      mandateVersion: mandate.message.version,
      policy: {
        dailyLimitUsdc: 1000,
        transactionCapUsdc: 100,
        contractAllowlist: [],
        recipientAllowlist: [],
        active: true,
        v2: {weeklyLimitUsdc: 0, monthlyLimitUsdc: 0, maxUnitsPerRequest: 0, cooldownSeconds: 0, expiresAt: null, serviceAllowlist: [], requireOnchainPolicy: false}
      }
    }];
    state.agentCredentials = [{
      agentId: mandate.message.agentId,
      agentKey: vectors.keys.agent.address,
      operatorAddress: vectors.keys.operator.address,
      expiresAt: vectors.registration.message.expiresAt,
      nonce: vectors.registration.message.nonce,
      signature: vectors.registration.signature,
      registeredAt: new Date().toISOString(),
      revokedAt: null
    }];
    state.agentMandates = [{
      mandateHash: mandate.structHash,
      agentId: mandate.message.agentId,
      agentKey: mandate.message.agentKey,
      operatorAddress: vectors.keys.operator.address,
      version: mandate.message.version,
      message: mandate.message,
      signature: mandate.signature,
      status: "active",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }];
    state.spendEnvelopeNonces = [];
  });
});

test.after(async () => {
  await rm(tempDir, {recursive: true, force: true});
});

const at = (seconds: number) => new Date(seconds * 1000);

function expectedFor(envelope: Vectors["envelope"]["message"]) {
  return {
    serviceId: envelope.serviceId,
    recipient: envelope.recipient,
    amountAtomic: BigInt(envelope.amountAtomic),
    asset: envelope.asset,
    chainId: envelope.chainId,
    requestHash: envelope.requestHash
  };
}

test("vectors: backend domain and types match", () => {
  assert.deepEqual(envelopes.NEXORA_AGENT_DOMAIN, vectors.domain);
  assert.deepEqual(envelopes.agentRegistrationTypes.AgentRegistration, vectors.types.AgentRegistration);
  assert.deepEqual(envelopes.mandateTypes.Mandate, vectors.types.Mandate);
  assert.deepEqual(envelopes.spendEnvelopeTypes.SpendEnvelope, vectors.types.SpendEnvelope);
});

test("vectors: backend hashes, header parsing and request binding match", () => {
  assert.equal(envelopes.hashMandate(vectors.mandate.message), vectors.mandate.structHash);
  assert.equal(envelopes.hashSpendEnvelope(vectors.envelope.message), vectors.envelope.structHash);
  assert.deepEqual(envelopes.parseEnvelope(vectors.envelope.header), {envelope: vectors.envelope.message, signature: vectors.envelope.signature});
  const {resource, authorizationNonce, requestHash} = vectors.facilitatorRequestHash;
  assert.equal(envelopes.facilitatorRequestHash(resource, authorizationNonce), requestHash);
});

test("vectors: the SDK-signed envelope verifies in the backend and its nonce is consumed once", async () => {
  const signed = envelopes.parseEnvelope(vectors.envelope.header);
  const result = await envelopes.verifySpendEnvelope(signed, expectedFor(signed.envelope), {now: at(vectors.verifyAt)});
  assert.equal(result.agent.id, vectors.mandate.message.agentId);
  assert.equal(result.envelopeHash, vectors.envelope.structHash);
  assert.equal(result.mandateHash, vectors.mandate.structHash);

  await assert.rejects(
    envelopes.verifySpendEnvelope(signed, expectedFor(signed.envelope), {now: at(vectors.verifyAt)}),
    {code: "envelope_replayed"}
  );
});

test("vectors: every invalid case is rejected with the shared reason", async () => {
  for (const item of vectors.invalid) {
    await assert.rejects(
      envelopes.verifySpendEnvelope(
        {envelope: item.envelope, signature: item.signature},
        expectedFor(item.envelope),
        {now: at(item.verifyAt ?? vectors.verifyAt)}
      ),
      {code: item.reason},
      item.name
    );
  }
});

test("replay: two concurrent uses of one envelope, exactly one succeeds (file mode)", async () => {
  const signed = envelopes.parseEnvelope(vectors.envelope.header);
  const results = await Promise.allSettled(
    Array.from({length: 5}, () => envelopes.verifySpendEnvelope(signed, expectedFor(signed.envelope), {now: at(vectors.verifyAt)}))
  );
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
  for (const item of results.filter((entry) => entry.status === "rejected")) {
    assert.equal((item as PromiseRejectedResult).reason.code, "envelope_replayed");
  }
});

test("verify-only checks do not consume the nonce", async () => {
  const signed = envelopes.parseEnvelope(vectors.envelope.header);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await envelopes.verifySpendEnvelope(signed, expectedFor(signed.envelope), {now: at(vectors.verifyAt), consumeNonce: false});
  }
  assert.equal((await store.readStore()).spendEnvelopeNonces.length, 0);
});

test("mandate validity window: not yet valid, then expired", async () => {
  const signed = envelopes.parseEnvelope(vectors.envelope.header);
  await assert.rejects(
    envelopes.verifySpendEnvelope(signed, expectedFor(signed.envelope), {now: at(vectors.mandate.message.validFrom - 1)}),
    {code: "mandate_not_yet_valid"}
  );
  await assert.rejects(
    envelopes.verifySpendEnvelope(signed, expectedFor(signed.envelope), {now: at(vectors.mandate.message.validUntil + 1)}),
    {code: "mandate_expired"}
  );
});

test("each stored mandate field, tampered after signing, fails the operator signature", async () => {
  const signed = envelopes.parseEnvelope(vectors.envelope.header);
  const fields: Array<[keyof Vectors["mandate"]["message"], unknown]> = [
    ["maxPerTxUsdc", "999000000"],
    ["dailyLimitUsdc", "999000000"],
    ["allowedServices", ["svc-x402"]],
    ["allowedRecipients", ["0x3333333333333333333333333333333333333333"]],
    ["chainIds", [5042002]],
    ["validFrom", vectors.mandate.message.validFrom - 1],
    ["validUntil", vectors.mandate.message.validUntil - 1]
  ];
  for (const [field, value] of fields) {
    await store.updateStore((state) => {
      state.agentMandates[0].message = {...vectors.mandate.message, [field]: value};
    });
    await assert.rejects(
      envelopes.verifySpendEnvelope(signed, expectedFor(signed.envelope), {now: at(vectors.verifyAt)}),
      {code: "mandate_bad_signature"},
      String(field)
    );
  }

  // A stored mandate whose hash and message agree but whose signature is not
  // the operator's (for example written by hand into the store).
  await store.updateStore((state) => {
    state.agentMandates[0].message = vectors.mandate.message;
    state.agentMandates[0].signature = vectors.envelope.signature;
  });
  await assert.rejects(
    envelopes.verifySpendEnvelope(signed, expectedFor(signed.envelope), {now: at(vectors.verifyAt)}),
    {code: "mandate_bad_signature"}
  );
});
