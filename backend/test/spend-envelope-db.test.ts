import assert from "node:assert/strict";
import test from "node:test";

// DB-mode replay guard for spend envelopes: the spend_envelope_nonces primary
// key must let exactly one of several concurrent claims of the same
// (agentKey, nonce) through. Requires a real Postgres; skips cleanly when
// TEST_DATABASE_URL is unset, like money-path-db.test.ts.
// Run with:  TEST_DATABASE_URL=postgres://... npm test

const databaseUrl = process.env.TEST_DATABASE_URL ?? "";
const maybe = databaseUrl ? test : test.skip;

let store: typeof import("../src/store.js");

test.before(async () => {
  if (!databaseUrl) return;
  process.env.DATABASE_URL = databaseUrl;
  store = await import("../src/store.js");
});

maybe("DB mode: concurrent claims of one envelope nonce, exactly one succeeds", async () => {
  const agentKey = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
  const nonce = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`;
  const expiresAt = Math.floor(Date.now() / 1000) + 300;

  assert.equal(await store.spendEnvelopeNonceUsed({agentKey, nonce}), false);
  const results = await Promise.allSettled(
    Array.from({length: 8}, () => store.claimSpendEnvelopeNonce({agentKey, nonce, expiresAt}))
  );
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
  for (const item of results.filter((entry) => entry.status === "rejected")) {
    assert.ok((item as PromiseRejectedResult).reason instanceof store.SpendEnvelopeReplayError);
  }
  // Case-insensitive: the same key and nonce in other casing is still a replay.
  await assert.rejects(store.claimSpendEnvelopeNonce({agentKey: agentKey.toLowerCase(), nonce: nonce.toUpperCase().replace("0X", "0x"), expiresAt}), store.SpendEnvelopeReplayError);
  assert.equal(await store.spendEnvelopeNonceUsed({agentKey, nonce}), true);
});
