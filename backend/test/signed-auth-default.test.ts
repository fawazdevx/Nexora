import assert from "node:assert/strict";
import test from "node:test";
import {privateKeyToAccount} from "viem/accounts";

// Signed wallet auth must be the default. Unsigned sessions are only allowed
// when a developer explicitly opts in with NEXORA_ALLOW_UNSIGNED_AUTH=true.
// Explicitly blank the flags so a developer's local .env cannot change the
// result (loadLocalEnv only fills variables that are undefined).
process.env.NEXORA_ALLOW_UNSIGNED_AUTH = "";
process.env.NEXORA_REQUIRE_SIGNED_AUTH = "";
process.env.NEXORA_AUTH_SECRET = "signed-auth-default-test-secret";

const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const other = privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba");
const security = await import("../src/security.js");

function withFlags(flags: {allowUnsigned?: string; requireSigned?: string}, run: () => Promise<void> | void) {
  return async () => {
    const previous = {
      allow: process.env.NEXORA_ALLOW_UNSIGNED_AUTH,
      require: process.env.NEXORA_REQUIRE_SIGNED_AUTH
    };
    process.env.NEXORA_ALLOW_UNSIGNED_AUTH = flags.allowUnsigned ?? "";
    process.env.NEXORA_REQUIRE_SIGNED_AUTH = flags.requireSigned ?? "";
    try {
      await run();
    } finally {
      process.env.NEXORA_ALLOW_UNSIGNED_AUTH = previous.allow;
      process.env.NEXORA_REQUIRE_SIGNED_AUTH = previous.require;
    }
  };
}

test("assertTokenAddress enforces a wallet session when no auth flag is set", withFlags({}, () => {
  assert.throws(
    () => security.assertTokenAddress({tokenValid: false}, account.address, "operatorAddress"),
    /operatorAddress authentication required/
  );
}));

test("NEXORA_REQUIRE_SIGNED_AUTH=false alone no longer disables signed auth", withFlags({requireSigned: "false"}, () => {
  assert.throws(
    () => security.assertTokenAddress({tokenValid: false}, account.address, "operatorAddress"),
    /authentication required/
  );
}));

test("NEXORA_REQUIRE_SIGNED_AUTH=true wins over the dev opt-out", withFlags({allowUnsigned: "true", requireSigned: "true"}, () => {
  assert.throws(
    () => security.assertTokenAddress({tokenValid: false}, account.address, "operatorAddress"),
    /authentication required/
  );
}));

test("NEXORA_ALLOW_UNSIGNED_AUTH=true relaxes assertTokenAddress for local development", withFlags({allowUnsigned: "true"}, () => {
  assert.equal(security.assertTokenAddress({tokenValid: false}, account.address, "operatorAddress"), account.address);
}));

test("strict assertAuthenticatedTokenAddress ignores the dev opt-out", withFlags({allowUnsigned: "true"}, () => {
  assert.throws(
    () => security.assertAuthenticatedTokenAddress({tokenValid: false}, account.address, "operatorAddress"),
    /authentication required/
  );
}));

test("verifyAuthSignature refuses to issue a token without a signature by default", withFlags({}, async () => {
  const nonce = security.issueAuthNonce(account.address);
  await assert.rejects(
    () => security.verifyAuthSignature({address: account.address, nonce}),
    /auth signature is required/
  );
}));

test("verifyAuthSignature rejects a signature from a different wallet", withFlags({}, async () => {
  const nonce = security.issueAuthNonce(account.address);
  const signature = await other.signMessage({message: nonce});
  await assert.rejects(
    () => security.verifyAuthSignature({address: account.address, nonce, signature}),
    /auth signature is invalid/
  );
}));

test("verifyAuthSignature issues a usable token for a valid wallet signature", withFlags({}, async () => {
  const nonce = security.issueAuthNonce(account.address);
  const signature = await account.signMessage({message: nonce});
  const token = await security.verifyAuthSignature({address: account.address, nonce, signature});
  const auth = security.authContext(`Bearer ${token}`);
  assert.equal(security.assertTokenAddress(auth, account.address), account.address);
}));

test("verifyAuthSignature only skips the signature with NEXORA_ALLOW_UNSIGNED_AUTH=true", withFlags({allowUnsigned: "true"}, async () => {
  const nonce = security.issueAuthNonce(account.address);
  const token = await security.verifyAuthSignature({address: account.address, nonce});
  assert.equal(security.authContext(`Bearer ${token}`).tokenValid, true);
}));
