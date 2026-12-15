import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test, {mock} from "node:test";
import {privateKeyToAccount} from "viem/accounts";

// End to end through the HTTP router: register an agent key, sign a mandate,
// then pay with signed spend envelopes on POST /api/x402/authorize and on the
// public facilitator (/x402/verify, /api/x402/facilitator-settle).
// Design: docs/agent-identity-and-spend-envelopes.md. All keys are public
// Anvil development keys.

const operator = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const stranger = privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba");
const agentKey = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const otherAgentKey = privateKeyToAccount("0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e");
const payer = privateKeyToAccount("0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a");
const publisher = "0x3333333333333333333333333333333333333333";
const treasury = "0x4444444444444444444444444444444444444444";
const ledger = "0x5555555555555555555555555555555555555555";
const usdc = "0x6666666666666666666666666666666666666666";
const arcChainId = 5042002;
const resource = "https://seller.example/paid";
const domain = {name: "Nexora Agent Payments", version: "1"} as const;
const envelopeTypes = {
  SpendEnvelope: [
    {name: "mandateHash", type: "bytes32"},
    {name: "serviceId", type: "string"},
    {name: "recipient", type: "address"},
    {name: "amountAtomic", type: "uint256"},
    {name: "asset", type: "address"},
    {name: "chainId", type: "uint256"},
    {name: "requestHash", type: "bytes32"},
    {name: "nonce", type: "bytes32"},
    {name: "expiresAt", type: "uint64"}
  ]
} as const;

type Account = typeof operator;
type Envelope = {
  mandateHash: string;
  serviceId: string;
  recipient: string;
  amountAtomic: string;
  asset: string;
  chainId: number;
  requestHash: string;
  nonce: string;
  expiresAt: number;
};

let tempDir = "";
let backend: typeof import("../src/router.js");
let store: typeof import("../src/store.js");
let envelopeModule: typeof import("../src/x402/spend-envelope.js");
let counter = 0;
const tokens = new Map<string, string>();

test.before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "nexora-spend-envelope-"));
  process.env.DATABASE_URL = "";
  process.env.NEXORA_STORE_PATH = join(tempDir, "store.json");
  process.env.NEXORA_AUTH_SECRET = "spend-envelope-test-secret";
  // Identity routes must stay strict even with the dev opt-out on.
  process.env.NEXORA_ALLOW_UNSIGNED_AUTH = "true";
  process.env.NEXORA_REQUIRE_SIGNED_AUTH = "";
  process.env.CIRCLE_API_KEY = "";
  process.env.CIRCLE_ENTITY_SECRET = "";
  process.env.X402_LEDGER_ADDRESS = ledger;
  process.env.TREASURY_ADDRESS = treasury;
  process.env.USDC_ADDRESS = usdc;
  // Public Anvil key #3; transactions are mocked below.
  process.env.FACILITATOR_PRIVATE_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";

  const realViem = await import("viem");
  mock.module("viem", {
    exports: {
      ...realViem,
      createPublicClient: () => ({
        readContract: async () => treasury,
        getTransactionReceipt: async () => ({logs: []}),
        waitForTransactionReceipt: async () => ({status: "success"})
      }),
      createWalletClient: () => ({
        writeContract: async () => `0x${"ab".repeat(32)}`
      })
    }
  });

  backend = await import("../src/router.js");
  store = await import("../src/store.js");
  envelopeModule = await import("../src/x402/spend-envelope.js");
});

test.beforeEach(async () => {
  await store.updateStore((state) => {
    state.agents = [agentRecord("agent-a", operator.address), agentRecord("agent-b", operator.address), agentRecord("stranger-agent", stranger.address)];
    state.services = [serviceRecord()];
    state.payments = [];
    state.notifications = [];
    state.facilitatorEvents = [];
    state.agentCredentials = [];
    state.agentMandates = [];
    state.spendEnvelopeNonces = [];
  });
});

test.after(async () => {
  await rm(tempDir, {recursive: true, force: true});
});

// ---------------------------------------------------------------------------
// Identity routes
// ---------------------------------------------------------------------------

test("identity routes require the operator's signed session", async () => {
  const anonymous = await call("GET", `/api/agents/agent-a/identity?operatorAddress=${operator.address}`);
  assert.equal(anonymous.status, 400);
  assert.match(errorOf(anonymous), /operatorAddress authentication required/);

  const impersonated = await call("GET", `/api/agents/agent-a/identity?operatorAddress=${operator.address}`, undefined, await tokenFor(stranger));
  assert.equal(impersonated.status, 400);
  assert.match(errorOf(impersonated), /operatorAddress authentication required/);

  const otherOperatorsAgent = await call("GET", `/api/agents/agent-a/identity?operatorAddress=${stranger.address}`, undefined, await tokenFor(stranger));
  assert.equal(otherOperatorsAgent.status, 403);

  const revoke = await call("POST", "/api/agents/agent-a/mandate/revoke", {operatorAddress: operator.address});
  assert.equal(revoke.status, 400);
});

test("registering an agent key stores its address only and needs the operator's signature", async () => {
  const token = await tokenFor(operator);
  const typed = await call("GET", `/api/agents/agent-a/keys/typed-data?operatorAddress=${operator.address}&agentKey=${agentKey.address}`, undefined, token);
  assert.equal(typed.status, 200, errorOf(typed));
  const typedData = typed.body as {message: Record<string, unknown>};

  const forged = await stranger.signTypedData(typed.body as never);
  const rejected = await call("POST", "/api/agents/agent-a/keys", {operatorAddress: operator.address, message: typedData.message, signature: forged}, token);
  assert.equal(rejected.status, 400);
  assert.match(errorOf(rejected), /signed by the agent's operator wallet/);

  const signature = await operator.signTypedData(typed.body as never);
  const registered = await call("POST", "/api/agents/agent-a/keys", {operatorAddress: operator.address, message: typedData.message, signature}, token);
  assert.equal(registered.status, 201, errorOf(registered));

  const reused = await call("POST", "/api/agents/agent-a/keys", {operatorAddress: operator.address, message: typedData.message, signature}, token);
  assert.equal(reused.status, 400);
  assert.match(errorOf(reused), /nonce has already been used/);

  const credentials = (await store.readStore()).agentCredentials;
  assert.equal(credentials.length, 1);
  assert.deepEqual(Object.keys(credentials[0]).sort(), ["agentId", "agentKey", "expiresAt", "nonce", "operatorAddress", "registeredAt", "revokedAt", "signature"]);
  assert.equal(credentials[0].agentKey, agentKey.address);
});

test("a mandate mirrors the policy and must be signed by the operator", async () => {
  const token = await tokenFor(operator);
  await registerKey("agent-a", agentKey.address);
  const typed = await call("GET", `/api/agents/agent-a/mandate/typed-data?operatorAddress=${operator.address}&agentKey=${agentKey.address}`, undefined, token);
  assert.equal(typed.status, 200, errorOf(typed));
  const body = typed.body as {message: Record<string, unknown>; mandateHash: string};
  assert.equal(body.message.maxPerTxUsdc, "100000000");
  assert.equal(body.message.dailyLimitUsdc, "1000000000");
  assert.equal(body.message.version, 1);

  const forged = await stranger.signTypedData(typed.body as never);
  const rejected = await call("POST", "/api/agents/agent-a/mandate", {operatorAddress: operator.address, message: body.message, signature: forged}, token);
  assert.equal(rejected.status, 400);
  assert.match(errorOf(rejected), /signed by the agent's operator wallet/);

  const tampered = {...body.message, maxPerTxUsdc: "999000000"};
  const tamperedSignature = await operator.signTypedData({...(typed.body as object), message: tampered} as never);
  const mismatched = await call("POST", "/api/agents/agent-a/mandate", {operatorAddress: operator.address, message: tampered, signature: tamperedSignature}, token);
  assert.equal(mismatched.status, 400);
  assert.match(errorOf(mismatched), /do not match the agent's current policy/);

  const signature = await operator.signTypedData(typed.body as never);
  const accepted = await call("POST", "/api/agents/agent-a/mandate", {operatorAddress: operator.address, message: body.message, signature}, token);
  assert.equal(accepted.status, 201, errorOf(accepted));
  assert.equal((accepted.body as {mandateHash: string}).mandateHash, body.mandateHash);

  const identity = await call("GET", `/api/agents/agent-a/identity?operatorAddress=${operator.address}`, undefined, token);
  const status = identity.body as {mandateVersion: number; keys: Array<{agentKey: string; active: boolean}>; mandates: Array<{status: string; matchesPolicy: boolean}>};
  assert.equal(status.mandateVersion, 1);
  assert.deepEqual(status.keys.map((key) => [key.agentKey, key.active]), [[agentKey.address, true]]);
  assert.deepEqual(status.mandates.map((item) => [item.status, item.matchesPolicy]), [["active", true]]);
});

test("a mandate cannot name a key registered to a different agent", async () => {
  await registerKey("agent-b", otherAgentKey.address);
  const response = await call(
    "GET",
    `/api/agents/agent-a/mandate/typed-data?operatorAddress=${operator.address}&agentKey=${otherAgentKey.address}`,
    undefined,
    await tokenFor(operator)
  );
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /register the agent key/);
});

// ---------------------------------------------------------------------------
// Authorize path
// ---------------------------------------------------------------------------

test("authorize: a valid envelope attributes the payment to the mandate's agent and records the receipt hashes", async () => {
  const mandateHash = await setUpMandate("agent-a", agentKey);
  const requestHash = nextHash();
  const envelope = buildEnvelope({mandateHash, requestHash});
  const response = await authorize({requestHash}, await envelopeHeader(envelope, agentKey));
  assert.equal(response.status, 200, errorOf(response));

  const payment = (await store.readStore()).payments.find((item) => item.requestHash === requestHash);
  assert.equal(payment?.status, "authorized");
  assert.equal(payment?.agentId, "agent-a");
  assert.equal(payment?.mandateHash, mandateHash);
  assert.equal(payment?.envelopeHash, envelopeModule.hashSpendEnvelope(envelope));
});

test("authorize: without an envelope and without requireEnvelope, behaviour is unchanged", async () => {
  const response = await authorize({requestHash: nextHash(), agentId: "agent-a"});
  assert.equal(response.status, 200, errorOf(response));
  const payment = (await store.readStore()).payments[0];
  assert.equal(payment.envelopeHash, undefined);
  assert.equal(payment.mandateHash, undefined);
});

test("authorize: requireEnvelope on the policy or the service rejects a payment without an envelope", async () => {
  await store.updateStore((state) => {
    state.agents[0].policy.v2 = {...state.agents[0].policy.v2!, requireEnvelope: true};
  });
  const byPolicy = await authorize({requestHash: nextHash(), agentId: "agent-a"});
  assert.equal(byPolicy.status, 403);
  assert.equal(codeOf(byPolicy), "envelope_required");

  await store.updateStore((state) => {
    state.agents[0].policy.v2 = {...state.agents[0].policy.v2!, requireEnvelope: false};
    state.services[0].manifest.requireEnvelope = true;
  });
  const byService = await authorize({requestHash: nextHash(), agentId: "agent-a"});
  assert.equal(byService.status, 403);
  assert.equal(codeOf(byService), "envelope_required");
  assert.equal((await store.readStore()).payments.length, 0);
});

test("authorize: a malformed envelope is rejected, never ignored", async () => {
  const response = await authorize({requestHash: nextHash(), agentId: "agent-a"}, "not-an-envelope");
  assert.equal(response.status, 403);
  assert.equal(codeOf(response), "envelope_malformed");
});

test("authorize: an envelope field changed after signing fails the agent signature", async () => {
  const mandateHash = await setUpMandate("agent-a", agentKey);
  const requestHash = nextHash();
  const envelope = buildEnvelope({mandateHash, requestHash});
  const signature = await agentKey.signTypedData({domain, types: envelopeTypes, primaryType: "SpendEnvelope", message: envelope as never});
  const tampered = {...envelope, amountAtomic: "10001"};
  const header = Buffer.from(JSON.stringify({envelope: tampered, signature})).toString("base64url");
  const response = await authorize({requestHash}, header);
  assert.equal(codeOf(response), "envelope_bad_signature");
});

test("authorize: each envelope field must match the actual payment", async () => {
  const mandateHash = await setUpMandate("agent-a", agentKey);
  const cases: Array<[Partial<Envelope>, string]> = [
    [{amountAtomic: "20000"}, "envelope_mismatch:amountAtomic"],
    [{recipient: "0x9999999999999999999999999999999999999999"}, "envelope_mismatch:recipient"],
    [{asset: "0x7777777777777777777777777777777777777777"}, "envelope_mismatch:asset"],
    [{chainId: 84532}, "envelope_mismatch:chainId"],
    [{requestHash: `0x${"ee".repeat(32)}`}, "envelope_mismatch:requestHash"],
    [{serviceId: "svc-other"}, "envelope_mismatch:serviceId"]
  ];
  for (const [override, code] of cases) {
    const requestHash = nextHash();
    const response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash, ...override}), agentKey));
    assert.equal(codeOf(response), code, JSON.stringify(override));
  }
  assert.equal((await store.readStore()).payments.length, 0);
});

test("authorize: envelopes signed by the wrong key are rejected", async () => {
  const mandateHash = await setUpMandate("agent-a", agentKey);
  await registerKey("agent-b", otherAgentKey.address);
  for (const signer of [stranger, otherAgentKey]) {
    const requestHash = nextHash();
    const response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), signer));
    assert.equal(codeOf(response), "envelope_bad_signature");
  }
});

test("authorize: an envelope for one agent cannot be spent as another agent", async () => {
  const mandateHash = await setUpMandate("agent-a", agentKey);
  const requestHash = nextHash();
  const response = await authorize({requestHash, agentId: "agent-b"}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), agentKey));
  assert.equal(codeOf(response), "agent_mismatch");
});

test("authorize: an unknown mandate hash is rejected", async () => {
  await setUpMandate("agent-a", agentKey);
  const requestHash = nextHash();
  const response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash: `0x${"12".repeat(32)}`, requestHash}), agentKey));
  assert.equal(codeOf(response), "mandate_unknown");
});

test("authorize: mandate bounds (per-transaction cap, chains, recipients, services)", async () => {
  await setPolicy("agent-a", {transactionCapUsdc: 0.01});
  let mandateHash = await setUpMandate("agent-a", agentKey);
  let requestHash = nextHash();
  let response = await authorize({requestHash, units: 2}, await envelopeHeader(buildEnvelope({mandateHash, requestHash, amountAtomic: "20000"}), agentKey));
  assert.equal(codeOf(response), "mandate_exceeded:maxPerTxUsdc");

  await setPolicy("agent-a", {transactionCapUsdc: 100});
  mandateHash = await setUpMandate("agent-a", agentKey, {chainIds: "84532"});
  requestHash = nextHash();
  response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), agentKey));
  assert.equal(codeOf(response), "mandate_exceeded:chainId");

  await setPolicy("agent-a", {recipientAllowlist: ["0x9999999999999999999999999999999999999999"]});
  mandateHash = await setUpMandate("agent-a", agentKey);
  requestHash = nextHash();
  response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), agentKey));
  assert.equal(codeOf(response), "mandate_exceeded:recipient");

  await setPolicy("agent-a", {recipientAllowlist: [], serviceAllowlist: ["svc-other"]});
  mandateHash = await setUpMandate("agent-a", agentKey);
  requestHash = nextHash();
  response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), agentKey));
  assert.equal(codeOf(response), "mandate_exceeded:serviceId");
});

test("authorize: the daily limit is still enforced by the policy engine", async () => {
  await setPolicy("agent-a", {dailyLimitUsdc: 0.015});
  const mandateHash = await setUpMandate("agent-a", agentKey);
  await store.insertPayment(settledPayment("agent-a", 0.01));
  const requestHash = nextHash();
  const response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), agentKey));
  assert.equal(response.status, 402);
  assert.equal((response.body as {remediation: {code: string}}).remediation.code, "daily_limit_exceeded");
  const blocked = (await store.readStore()).payments.find((item) => item.requestHash === requestHash);
  assert.equal(blocked?.status, "policy_blocked");
  assert.equal(blocked?.mandateHash, mandateHash);
});

test("authorize: revoking the mandate, editing the policy or revoking the key stops the envelope", async () => {
  const token = await tokenFor(operator);
  let mandateHash = await setUpMandate("agent-a", agentKey);
  const revoked = await call("POST", "/api/agents/agent-a/mandate/revoke", {operatorAddress: operator.address}, token);
  assert.equal(revoked.status, 200, errorOf(revoked));
  let requestHash = nextHash();
  let response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), agentKey));
  assert.equal(codeOf(response), "mandate_revoked");

  mandateHash = await setUpMandate("agent-a", agentKey);
  await setPolicy("agent-a", {dailyLimitUsdc: 500});
  requestHash = nextHash();
  response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), agentKey));
  assert.equal(codeOf(response), "mandate_superseded");
  const identity = await call("GET", `/api/agents/agent-a/identity?operatorAddress=${operator.address}`, undefined, token);
  assert.equal((identity.body as {mandates: Array<{matchesPolicy: boolean}>}).mandates[0].matchesPolicy, false);

  mandateHash = await setUpMandate("agent-a", agentKey);
  const keyRevoked = await call("DELETE", `/api/agents/agent-a/keys/${agentKey.address}`, {operatorAddress: operator.address}, token);
  assert.equal(keyRevoked.status, 200, errorOf(keyRevoked));
  requestHash = nextHash();
  response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash}), agentKey));
  assert.equal(codeOf(response), "agent_key_revoked");
});

test("authorize: a superseded mandate stops working once a newer one is signed", async () => {
  const first = await setUpMandate("agent-a", agentKey);
  await setUpMandate("agent-a", agentKey);
  const requestHash = nextHash();
  const response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash: first, requestHash}), agentKey));
  assert.equal(codeOf(response), "mandate_revoked");
});

test("authorize: expired and over-long envelopes are rejected", async () => {
  const mandateHash = await setUpMandate("agent-a", agentKey);
  const now = Math.floor(Date.now() / 1000);
  let requestHash = nextHash();
  let response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash, expiresAt: now - 5}), agentKey));
  assert.equal(codeOf(response), "envelope_expired");
  requestHash = nextHash();
  response = await authorize({requestHash}, await envelopeHeader(buildEnvelope({mandateHash, requestHash, expiresAt: now + 3600}), agentKey));
  assert.equal(codeOf(response), "envelope_ttl_too_long");
});

// ---------------------------------------------------------------------------
// Protocol facilitator path (D5)
// ---------------------------------------------------------------------------

test("facilitator: verify checks the envelope without consuming it, settle consumes it and records the agent", async () => {
  const mandateHash = await setUpMandate("agent-a", agentKey);
  const payment = await eip3009Payment();
  const envelope = buildEnvelope({
    mandateHash,
    serviceId: "",
    requestHash: envelopeModule.facilitatorRequestHash(resource, payment.paymentPayload.payload.authorization.nonce)
  });
  const header = await envelopeHeader(envelope, agentKey);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const verified = await call("POST", "/x402/verify", {...payment, envelope: header});
    assert.equal((verified.body as {isValid: boolean}).isValid, true, JSON.stringify(verified.body));
    assert.equal("verifiedEnvelope" in (verified.body as object), false);
  }

  const settled = await call("POST", "/api/x402/facilitator-settle", payment, undefined, {"x-nexora-envelope": header});
  assert.equal((settled.body as {success: boolean}).success, true, JSON.stringify(settled.body));
  const record = (await store.readStore()).payments.find((item) => item.status === "settled");
  assert.equal(record?.agentId, "agent-a");
  assert.equal(record?.agentWallet, payer.address);
  assert.equal(record?.mandateHash, mandateHash);
  assert.equal(record?.envelopeHash, envelopeModule.hashSpendEnvelope(envelope));
  assert.equal((await store.readStore()).spendEnvelopeNonces.length, 1);
});

test("facilitator: the envelope must bind this payment authorization", async () => {
  const mandateHash = await setUpMandate("agent-a", agentKey);
  const payment = await eip3009Payment();
  const header = await envelopeHeader(buildEnvelope({mandateHash, serviceId: "", requestHash: `0x${"ee".repeat(32)}`}), agentKey);
  const verified = await call("POST", "/x402/verify", {...payment, envelope: header});
  assert.deepEqual(pick(verified.body, ["isValid", "invalidReason"]), {isValid: false, invalidReason: "envelope_mismatch:requestHash"});
});

test("facilitator: with an envelope, the agent's policy is enforced on this path", async () => {
  await setPolicy("agent-a", {dailyLimitUsdc: 0.015});
  const mandateHash = await setUpMandate("agent-a", agentKey);
  await store.insertPayment(settledPayment("agent-a", 0.01));
  const payment = await eip3009Payment();
  const header = await envelopeHeader(buildEnvelope({
    mandateHash,
    serviceId: "",
    requestHash: envelopeModule.facilitatorRequestHash(resource, payment.paymentPayload.payload.authorization.nonce)
  }), agentKey);
  const settled = await call("POST", "/api/x402/facilitator-settle", {...payment, envelope: header});
  assert.deepEqual(pick(settled.body, ["success", "errorReason"]), {success: false, errorReason: "policy_blocked: daily_limit_exceeded"});
});

test("facilitator: requireEnvelope in the requirements rejects a payment without one; no flag keeps today's behaviour", async () => {
  const required = await eip3009Payment({requireEnvelope: true});
  const rejected = await call("POST", "/x402/verify", required);
  assert.deepEqual(pick(rejected.body, ["isValid", "invalidReason"]), {isValid: false, invalidReason: "envelope_required"});

  const plain = await eip3009Payment();
  const settled = await call("POST", "/api/x402/facilitator-settle", plain);
  assert.equal((settled.body as {success: boolean}).success, true, JSON.stringify(settled.body));
  const record = (await store.readStore()).payments.find((item) => item.status === "settled");
  assert.equal(record?.agentId, null);
  assert.equal(record?.envelopeHash, undefined);
});

test("facilitator: BotChain (Meridian) refuses envelopes instead of ignoring them", async () => {
  const response = await call("POST", "/x402/verify", {
    paymentPayload: {x402Version: 1, scheme: "exact", network: "bot-chain-testnet", payload: {}},
    paymentRequirements: {scheme: "exact", network: "bot-chain-testnet"},
    envelope: "anything"
  });
  assert.deepEqual(response.body, {isValid: false, invalidReason: "envelope_unsupported_network"});
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function agentRecord(id: string, operatorAddress: string) {
  return {
    id,
    walletKind: "circle_developer",
    operatorAddress,
    arcName: null,
    address: "0x2222222222222222222222222222222222222222",
    circleWalletStatus: "ready",
    createdAt: new Date().toISOString(),
    policy: {
      dailyLimitUsdc: 1000,
      transactionCapUsdc: 100,
      contractAllowlist: [],
      recipientAllowlist: [],
      active: true,
      v2: {
        weeklyLimitUsdc: 0,
        monthlyLimitUsdc: 0,
        maxUnitsPerRequest: 0,
        cooldownSeconds: 0,
        expiresAt: null,
        serviceAllowlist: [],
        requireOnchainPolicy: false
      }
    }
  } as never;
}

function serviceRecord() {
  return {
    id: "svc-x402",
    chainServiceId: 1,
    settlementChainId: arcChainId,
    publisherAddress: publisher,
    name: "x402 Service",
    endpointHash: "0x" + "0".repeat(64),
    pricePerUnitUsdc: 0.01,
    active: true,
    featured: false,
    createdAt: new Date().toISOString(),
    manifest: {
      kind: "generic",
      version: "1.0.0",
      description: "d",
      inputSchema: [],
      outputSchema: [],
      revenueMode: "per_execution",
      platformFeeBps: 0
    }
  } as never;
}

function settledPayment(agentId: string, amountUsdc: number) {
  return {
    id: `settled-${nextHash()}`,
    serviceId: "svc-x402",
    serviceName: "x402 Service",
    payer: operator.address,
    agentId,
    publisherAddress: publisher,
    amountUsdc,
    units: 1,
    requestHash: nextHash(),
    status: "settled" as const,
    createdAt: new Date().toISOString(),
    settledAt: new Date().toISOString()
  };
}

async function setPolicy(agentId: string, changes: {transactionCapUsdc?: number; dailyLimitUsdc?: number; recipientAllowlist?: string[]; serviceAllowlist?: string[]}) {
  await store.updateStore((state) => {
    const agent = state.agents.find((item) => item.id === agentId)!;
    if (changes.transactionCapUsdc !== undefined) agent.policy.transactionCapUsdc = changes.transactionCapUsdc;
    if (changes.dailyLimitUsdc !== undefined) agent.policy.dailyLimitUsdc = changes.dailyLimitUsdc;
    if (changes.recipientAllowlist) agent.policy.recipientAllowlist = changes.recipientAllowlist;
    if (changes.serviceAllowlist) agent.policy.v2 = {...agent.policy.v2!, serviceAllowlist: changes.serviceAllowlist};
  });
}

async function registerKey(agentId: string, key: string) {
  const token = await tokenFor(operator);
  const typed = await call("GET", `/api/agents/${agentId}/keys/typed-data?operatorAddress=${operator.address}&agentKey=${key}`, undefined, token);
  assert.equal(typed.status, 200, errorOf(typed));
  const signature = await operator.signTypedData(typed.body as never);
  const registered = await call("POST", `/api/agents/${agentId}/keys`, {operatorAddress: operator.address, message: (typed.body as {message: unknown}).message, signature}, token);
  assert.equal(registered.status, 201, errorOf(registered));
}

// Registers the key if needed, then signs and submits the next mandate.
async function setUpMandate(agentId: string, key: Account, query: Record<string, string> = {}) {
  const token = await tokenFor(operator);
  const state = await store.readStore();
  if (!state.agentCredentials.some((item) => item.agentId === agentId && item.agentKey === key.address && !item.revokedAt)) {
    await registerKey(agentId, key.address);
  }
  const params = new URLSearchParams({operatorAddress: operator.address, agentKey: key.address, ...query});
  const typed = await call("GET", `/api/agents/${agentId}/mandate/typed-data?${params}`, undefined, token);
  assert.equal(typed.status, 200, errorOf(typed));
  const signature = await operator.signTypedData(typed.body as never);
  const submitted = await call("POST", `/api/agents/${agentId}/mandate`, {operatorAddress: operator.address, message: (typed.body as {message: unknown}).message, signature}, token);
  assert.equal(submitted.status, 201, errorOf(submitted));
  return (submitted.body as {mandateHash: string}).mandateHash;
}

function buildEnvelope(input: Partial<Envelope> & {mandateHash: string; requestHash: string}): Envelope {
  return {
    serviceId: "svc-x402",
    recipient: publisher,
    amountAtomic: "10000",
    asset: usdc,
    chainId: arcChainId,
    nonce: `0x${randomHex(32)}`,
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    ...input
  };
}

async function envelopeHeader(envelope: Envelope, signer: Account) {
  const signature = await signer.signTypedData({domain, types: envelopeTypes, primaryType: "SpendEnvelope", message: envelope as never});
  return Buffer.from(JSON.stringify({envelope, signature})).toString("base64url");
}

async function eip3009Payment(extra: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from: payer.address,
    to: publisher,
    value: "10000",
    validAfter: String(now - 60),
    validBefore: String(now + 600),
    nonce: `0x${randomHex(32)}`
  };
  const signature = await payer.signTypedData({
    domain: {name: "USDC", version: "2", chainId: arcChainId, verifyingContract: usdc},
    types: {
      TransferWithAuthorization: [
        {name: "from", type: "address"},
        {name: "to", type: "address"},
        {name: "value", type: "uint256"},
        {name: "validAfter", type: "uint256"},
        {name: "validBefore", type: "uint256"},
        {name: "nonce", type: "bytes32"}
      ]
    },
    primaryType: "TransferWithAuthorization",
    message: {
      ...authorization,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as `0x${string}`
    }
  });
  return {
    paymentPayload: {x402Version: 1, scheme: "exact", network: "arc-testnet", payload: {signature, authorization}},
    paymentRequirements: {scheme: "exact", network: "arc-testnet", maxAmountRequired: "10000", resource, payTo: publisher, asset: usdc, extra}
  };
}

async function tokenFor(account: Account) {
  const cached = tokens.get(account.address);
  if (cached) return cached;
  const nonceResponse = await backend.handleAppRequest({method: "POST", url: "/api/auth/nonce", body: {address: account.address}});
  const nonce = (nonceResponse.body as {nonce: string}).nonce;
  const signature = await account.signMessage({message: nonce});
  const authResponse = await backend.handleAppRequest({method: "POST", url: "/api/auth/verify", body: {address: account.address, nonce, signature}});
  const token = (authResponse.body as {token: string}).token;
  tokens.set(account.address, token);
  return token;
}

async function authorize(body: {requestHash: string; agentId?: string; units?: number}, envelope?: string) {
  return call(
    "POST",
    "/api/x402/authorize",
    {serviceId: "svc-x402", payer: operator.address, units: 1, ...body},
    await tokenFor(operator),
    envelope ? {"x-nexora-envelope": envelope} : {}
  );
}

function call(method: string, url: string, body?: unknown, token?: string, headers: Record<string, string> = {}) {
  return backend.handleAppRequest({
    method,
    url,
    headers: {...(token ? {authorization: `Bearer ${token}`} : {}), ...headers},
    body: body as never
  });
}

function nextHash() {
  counter += 1;
  return `0x${counter.toString(16).padStart(64, "0")}`;
}

function randomHex(bytes: number) {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");
}

function pick(value: unknown, keys: string[]) {
  const record = value as Record<string, unknown>;
  return Object.fromEntries(keys.map((key) => [key, record[key]]));
}

function errorOf(response: {body?: unknown}) {
  return String((response.body as {error?: unknown} | undefined)?.error ?? "");
}

function codeOf(response: {body?: unknown}) {
  return String((response.body as {code?: unknown} | undefined)?.code ?? errorOf(response));
}
