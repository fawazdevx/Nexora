import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {privateKeyToAccount} from "viem/accounts";

// Agent trading on Extended (docs/perps-agent-trading.md): per-agent policy,
// risk checks, approvals, signer tokens and signer reports, end to end
// through the HTTP router. All keys are public Anvil development keys.

const operator = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const stranger = privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba");
const agentKey = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const otherKey = privateKeyToAccount("0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e");
const SIGNER_SECRET = "perps-route-test-secret-0123456789abcdef";

type Account = typeof operator;
type Json = Record<string, any>;

let tempDir = "";
let backend: typeof import("../src/router.js");
let store: typeof import("../src/store.js");
let tokens: typeof import("../src/perps/extended/signer-token.js");
let policyModule: typeof import("../src/perps/extended/policy.js");
const sessions = new Map<string, string>();
let orderCounter = 0;

test.before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "nexora-perps-extended-"));
  process.env.DATABASE_URL = "";
  process.env.NEXORA_STORE_PATH = join(tempDir, "store.json");
  process.env.NEXORA_AUTH_SECRET = "perps-extended-test-secret";
  // Perps routes must stay strict even with the dev opt-out on.
  process.env.NEXORA_ALLOW_UNSIGNED_AUTH = "true";
  process.env.NEXORA_REQUIRE_SIGNED_AUTH = "";
  process.env.NEXORA_PERPS_SIGNER_SECRET = SIGNER_SECRET;
  process.env.NEXORA_PERPS_MAINNET_ENABLED = "";
  backend = await import("../src/router.js");
  store = await import("../src/store.js");
  tokens = await import("../src/perps/extended/signer-token.js");
  policyModule = await import("../src/perps/extended/policy.js");
});

test.beforeEach(async () => {
  process.env.NEXORA_PERPS_SIGNER_SECRET = SIGNER_SECRET;
  process.env.NEXORA_PERPS_MAINNET_ENABLED = "";
  await store.updateStore((state) => {
    state.agents = [agentRecord("agent-a", operator.address), agentRecord("agent-b", stranger.address)];
    state.notifications = [];
    state.agentCredentials = [credential("agent-a", agentKey.address)];
    state.spendEnvelopeNonces = [];
    state.extendedPerpsPolicies = [];
    state.extendedPerpsOrders = [];
  });
});

test.after(async () => {
  await rm(tempDir, {recursive: true, force: true});
});

// ---------------------------------------------------------------------------
// Shared vectors with sdk/perps-signer
// ---------------------------------------------------------------------------

test("signer token vectors match the Python signer's vectors", () => {
  const vectors = JSON.parse(readFileSync(new URL("../../sdk/perps-signer/tests/vectors/signer-token.json", import.meta.url), "utf8"));
  assert.equal(tokens.canonicalJson(vectors.order), vectors.orderCanonicalJson);
  assert.equal(tokens.orderHash(vectors.order), vectors.orderHash);
  assert.equal(tokens.issueSignerToken(vectors.payload, vectors.secret), vectors.token);
  assert.deepEqual(tokens.verifySignerToken(vectors.token, vectors.secret, vectors.verifyAt), vectors.payload);
  assert.equal(tokens.reportSignature(vectors.report.body, vectors.secret), vectors.report.signature);
  for (const item of vectors.invalid) {
    assert.throws(() => tokens.verifySignerToken(item.token, vectors.secret, item.verifyAt ?? vectors.verifyAt), (error: any) => error.code === item.code, item.name);
  }
});

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

test("perps routes reject unauthenticated callers even with the dev flag set", async () => {
  const cases: Array<[string, string, unknown?]> = [
    ["GET", `/api/agents/agent-a/perps?operatorAddress=${operator.address}`],
    ["GET", `/api/perps/agents?operatorAddress=${operator.address}`],
    ["POST", "/api/agents/agent-a/perps/policy", {operatorAddress: operator.address, policy: policyBody()}],
    ["POST", "/api/agents/agent-a/perps/pause", {operatorAddress: operator.address}],
    ["POST", "/api/agents/agent-a/perps/check", {operatorAddress: operator.address, order: order()}],
    ["POST", "/api/agents/agent-a/perps/orders", {operatorAddress: operator.address, order: order()}],
    ["POST", "/api/agents/agent-a/perps/orders/perps_x/approve", {operatorAddress: operator.address}],
    ["POST", "/api/agents/agent-a/perps/orders/perps_x/signer-token", {operatorAddress: operator.address}]
  ];
  for (const [method, url, body] of cases) {
    const anonymous = await call(method, url, body);
    assert.equal(anonymous.status, 400, `${method} ${url}`);
    assert.match(errorOf(anonymous), /operatorAddress authentication required/);
    const impersonated = await call(method, url, body, await session(stranger));
    assert.equal(impersonated.status, 400, `${method} ${url} as stranger`);
  }
});

test("an operator cannot manage another operator's agent", async () => {
  const response = await call("POST", "/api/agents/agent-a/perps/policy", {operatorAddress: stranger.address, policy: policyBody()}, await session(stranger));
  assert.equal(response.status, 403);
});

test("the removed legacy perps route stays gone", async () => {
  const response = await call("POST", "/api/agents/agent-a/perps", {operatorAddress: operator.address}, await session(operator));
  assert.equal(response.status, 404);
});

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

test("the operator sets, pauses and resumes an agent's Extended policy", async () => {
  const saved = await setPolicy();
  assert.equal(saved.status, "active");
  assert.equal(saved.network, "testnet");
  assert.deepEqual(saved.allowedMarkets, ["BTC-USD", "ETH-USD"]);
  assert.equal(saved.version, 1);

  const paused = await call("POST", "/api/agents/agent-a/perps/pause", {operatorAddress: operator.address}, await session(operator));
  assert.equal((paused.body as Json).status, "paused");
  assert.equal((paused.body as Json).version, 2);
  const resumed = await call("POST", "/api/agents/agent-a/perps/resume", {operatorAddress: operator.address}, await session(operator));
  assert.equal((resumed.body as Json).status, "active");

  const status = await call("GET", `/api/agents/agent-a/perps?operatorAddress=${operator.address}`, undefined, await session(operator));
  assert.equal(status.status, 200);
  assert.equal((status.body as Json).policy.subAccountLabel, "agent-a desk");
  assert.equal((status.body as Json).config.signerConfigured, true);

  const summary = await call("GET", `/api/perps/agents?operatorAddress=${operator.address}`, undefined, await session(operator));
  assert.deepEqual((summary.body as Json).agents, [
    {agentId: "agent-a", hasPolicy: true, status: "active", network: "testnet", subAccountLabel: "agent-a desk", pendingApprovals: 0}
  ]);
});

test("policies refuse mainnet unless enabled, and refuse anything that looks like a key", async () => {
  const mainnet = await call("POST", "/api/agents/agent-a/perps/policy", {operatorAddress: operator.address, policy: policyBody({network: "mainnet"})}, await session(operator));
  assert.equal(mainnet.status, 400);
  assert.match(errorOf(mainnet), /mainnet trading is disabled/);

  for (const secretish of [`0x${"ab".repeat(32)}`, "a".repeat(32), "-----BEGIN PRIVATE KEY-----"]) {
    const response = await call("POST", "/api/agents/agent-a/perps/policy", {operatorAddress: operator.address, policy: policyBody({notes: `key ${secretish}`})}, await session(operator));
    assert.equal(response.status, 400);
    assert.match(errorOf(response), /looks like a key/);
  }

  const badLimits = await call("POST", "/api/agents/agent-a/perps/policy", {operatorAddress: operator.address, policy: policyBody({autoApproveUpToUsd: 5000})}, await session(operator));
  assert.equal(badLimits.status, 400);
  const badIndex = await call("POST", "/api/agents/agent-a/perps/policy", {operatorAddress: operator.address, policy: policyBody({accountIndex: 10})}, await session(operator));
  assert.equal(badIndex.status, 400);
});

// ---------------------------------------------------------------------------
// Risk checks
// ---------------------------------------------------------------------------

test("risk check: blocks, approvals and automatic approval", async () => {
  await setPolicy();
  const check = async (overrides: Json) => (await call("POST", "/api/agents/agent-a/perps/check", {operatorAddress: operator.address, order: order(overrides)}, await session(operator))).body as Json;

  const small = await check({qty: "0.001", price: "60000"});
  assert.equal(small.decision, "auto_approved");
  assert.equal(small.notionalUsd, 60);

  const medium = await check({qty: "0.01", price: "60000"});
  assert.equal(medium.decision, "needs_approval");
  assert.deepEqual(medium.reasons.map((item: Json) => item.code), ["above_auto_approve"]);

  const codes = async (overrides: Json) => (await check(overrides)).reasons.map((item: Json) => item.code);
  assert.deepEqual(await codes({market: "SOL-USD"}), ["market_not_allowed"]);
  assert.deepEqual(await codes({type: "MARKET", timeInForce: "IOC"}), ["order_type_not_allowed"]);
  assert.deepEqual(await codes({leverage: 6}), ["leverage_exceeded"]);
  assert.deepEqual(await codes({qty: "1", price: "60000"}), ["order_notional_exceeded", "daily_notional_exceeded"]);

  const noPolicy = await call("POST", "/api/agents/agent-a/perps/check", {operatorAddress: operator.address, order: order()}, await session(operator));
  assert.equal((noPolicy.body as Json).decision, "auto_approved");
  await store.updateStore((state) => {
    state.extendedPerpsPolicies = [];
  });
  const blocked = await call("POST", "/api/agents/agent-a/perps/check", {operatorAddress: operator.address, order: order()}, await session(operator));
  assert.deepEqual((blocked.body as Json).reasons.map((item: Json) => item.code), ["no_policy"]);
});

test("order input is validated", async () => {
  await setPolicy();
  for (const bad of [{qty: "-1"}, {qty: "0"}, {price: "abc"}, {side: "HOLD"}, {type: "STOP"}, {market: "BTC"}, {leverage: 0}, {type: "MARKET", timeInForce: "GTT"}, {clientOrderId: "has space"}]) {
    const response = await call("POST", "/api/agents/agent-a/perps/check", {operatorAddress: operator.address, order: order(bad)}, await session(operator));
    assert.equal(response.status, 400, JSON.stringify(bad));
  }
  assert.equal(policyModule.orderNotionalUsd({qty: "0.123456789", price: "100000.123456789"}), 12345.69);
});

test("pausing blocks new exposure but lets reduce-only orders through to approval", async () => {
  await setPolicy();
  await call("POST", "/api/agents/agent-a/perps/pause", {operatorAddress: operator.address}, await session(operator));
  const opening = await submit({qty: "0.001"});
  assert.equal(opening.status, "blocked");
  assert.deepEqual(opening.reasons.map((item: Json) => item.code), ["policy_paused"]);
  const closing = await submit({qty: "0.001", reduceOnly: true, side: "SELL"});
  assert.equal(closing.status, "pending_approval");
  assert.ok(closing.reasons.some((item: Json) => item.code === "paused_reduce_only"));
});

// ---------------------------------------------------------------------------
// Orders, approvals and signer tokens
// ---------------------------------------------------------------------------

test("an auto-approved order gets one signer token that the signer can verify", async () => {
  await setPolicy({accountIndex: 2});
  const created = await submit({qty: "0.001", price: "60000"});
  assert.equal(created.status, "approved");
  assert.equal(created.decidedBy, "policy");

  const issued = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/signer-token`, {operatorAddress: operator.address}, await session(operator));
  assert.equal(issued.status, 200, errorOf(issued));
  const {token, expiresAt} = issued.body as Json;
  const payload = tokens.verifySignerToken(token, SIGNER_SECRET, expiresAt - 1);
  assert.equal(payload.oid, created.id);
  assert.equal(payload.aid, "agent-a");
  assert.equal(payload.net, "testnet");
  assert.equal(payload.acct, 2);
  assert.deepEqual(payload.order, created.order);
  assert.equal(payload.oh, created.orderHash);
  assert.ok(payload.exp - payload.iat <= 60);

  const again = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/signer-token`, {operatorAddress: operator.address}, await session(operator));
  assert.equal(again.status, 409);

  // The signer reports the result with its HMAC.
  const report = {tokenId: payload.tid, orderId: created.id, status: "submitted", externalOrderId: "12345", error: null, ts: Math.floor(Date.now() / 1000)};
  const forged = await call("POST", "/api/perps/signer/report", report, undefined, {"x-nexora-signer-signature": tokens.reportSignature(report, "x".repeat(40))});
  assert.equal(forged.status, 401);
  const reported = await call("POST", "/api/perps/signer/report", report, undefined, {"x-nexora-signer-signature": tokens.reportSignature(report, SIGNER_SECRET)});
  assert.equal(reported.status, 200, errorOf(reported));
  assert.equal((reported.body as Json).status, "submitted");
  assert.equal((reported.body as Json).externalOrderId, "12345");
  const twice = await call("POST", "/api/perps/signer/report", report, undefined, {"x-nexora-signer-signature": tokens.reportSignature(report, SIGNER_SECRET)});
  assert.equal(twice.status, 409);

  const stale = {...report, ts: report.ts - 3600};
  const staleResponse = await call("POST", "/api/perps/signer/report", stale, undefined, {"x-nexora-signer-signature": tokens.reportSignature(stale, SIGNER_SECRET)});
  assert.equal(staleResponse.status, 401);
});

test("orders above the auto-approve limit wait for the operator", async () => {
  await setPolicy();
  const created = await submit({qty: "0.01", price: "60000"});
  assert.equal(created.status, "pending_approval");
  const notifications = (await store.readStore()).notifications;
  assert.ok(notifications.some((item) => item.title === "Perps order needs approval"));

  const early = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/signer-token`, {operatorAddress: operator.address}, await session(operator));
  assert.equal(early.status, 409);

  const byStranger = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/approve`, {operatorAddress: stranger.address}, await session(stranger));
  assert.equal(byStranger.status, 403);

  const approved = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/approve`, {operatorAddress: operator.address}, await session(operator));
  assert.equal((approved.body as Json).status, "approved");
  assert.equal((approved.body as Json).decidedBy, operator.address);
  const issued = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/signer-token`, {operatorAddress: operator.address}, await session(operator));
  assert.equal(issued.status, 200);

  const other = await submit({qty: "0.01", price: "60000"});
  const rejected = await call("POST", `/api/agents/agent-a/perps/orders/${other.id}/reject`, {operatorAddress: operator.address}, await session(operator));
  assert.equal((rejected.body as Json).status, "rejected");
  const decidedTwice = await call("POST", `/api/agents/agent-a/perps/orders/${other.id}/approve`, {operatorAddress: operator.address}, await session(operator));
  assert.equal(decidedTwice.status, 409);
});

test("approval re-checks the current policy and the daily limit", async () => {
  await setPolicy();
  const first = await submit({qty: "0.03", price: "60000"}); // $1800 pending
  const second = await submit({qty: "0.0333", price: "60000"}); // $1998 pending
  assert.equal(first.status, "pending_approval");
  assert.equal(second.status, "pending_approval");
  // Pending orders count toward the daily limit, so a third order is blocked.
  const third = await submit({qty: "0.03", price: "60000"});
  assert.equal(third.status, "blocked");
  assert.ok(third.reasons.some((item: Json) => item.code === "daily_notional_exceeded"));

  // Tighten the per-order limit: approving the first order now blocks it.
  await setPolicy({maxOrderNotionalUsd: 1000, dailyNotionalLimitUsd: 4000});
  const approved = await call("POST", `/api/agents/agent-a/perps/orders/${first.id}/approve`, {operatorAddress: operator.address}, await session(operator));
  assert.equal((approved.body as Json).status, "blocked");
  assert.ok((approved.body as Json).reasons.some((item: Json) => item.code === "order_notional_exceeded"));
});

test("a policy change after approval invalidates the signer token request", async () => {
  await setPolicy();
  const created = await submit({qty: "0.001"});
  assert.equal(created.status, "approved");
  await call("POST", "/api/agents/agent-a/perps/pause", {operatorAddress: operator.address}, await session(operator));
  await call("POST", "/api/agents/agent-a/perps/resume", {operatorAddress: operator.address}, await session(operator));
  const issued = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/signer-token`, {operatorAddress: operator.address}, await session(operator));
  assert.equal(issued.status, 409);
  assert.match(errorOf(issued), /policy changed/);
});

test("signer tokens need a configured signer secret", async () => {
  await setPolicy();
  const created = await submit({qty: "0.001"});
  process.env.NEXORA_PERPS_SIGNER_SECRET = "too-short";
  const issued = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/signer-token`, {operatorAddress: operator.address}, await session(operator));
  assert.equal(issued.status, 503);
});

test("duplicate clientOrderId is refused", async () => {
  await setPolicy();
  await submit({qty: "0.001", clientOrderId: "dup-1"});
  const again = await call("POST", "/api/agents/agent-a/perps/orders", {operatorAddress: operator.address, order: order({qty: "0.001", clientOrderId: "dup-1"})}, await session(operator));
  assert.equal(again.status, 409);
});

// ---------------------------------------------------------------------------
// Agent-key requests
// ---------------------------------------------------------------------------

test("an agent submits an order and fetches its signer token with its registered key", async () => {
  await setPolicy();
  const body = {order: order({qty: "0.001", clientOrderId: "agent-order-1"})};
  const hash = (await call("POST", "/api/agents/agent-a/perps/check", {operatorAddress: operator.address, ...body}, await session(operator))).body as Json;

  const header = await agentAuth(agentKey, {action: "submit_order", subject: hash.orderHash});
  const created = await call("POST", "/api/agents/agent-a/perps/orders", body, undefined, {"x-nexora-agent-auth": header});
  assert.equal(created.status, 201, errorOf(created));
  assert.equal((created.body as Json).requestedBy, "agent");
  assert.equal((created.body as Json).agentKey, agentKey.address);

  const replay = await call("POST", "/api/agents/agent-a/perps/orders", {order: order({qty: "0.001", clientOrderId: "agent-order-1"})}, undefined, {"x-nexora-agent-auth": header});
  assert.equal(replay.status, 403);
  assert.equal(codeOf(replay), "agent_auth_replayed");

  const orderId = (created.body as Json).id;
  const tokenHeader = await agentAuth(agentKey, {action: "signer_token", subject: orderId});
  const issued = await call("POST", `/api/agents/agent-a/perps/orders/${orderId}/signer-token`, {}, undefined, {"x-nexora-agent-auth": tokenHeader});
  assert.equal(issued.status, 200, errorOf(issued));
});

test("agent requests are refused for wrong keys, other orders, other agents and long expiries", async () => {
  await setPolicy();
  const body = {order: order({qty: "0.001", clientOrderId: "agent-order-2"})};
  const hash = tokens.orderHash(policyModule.parseOrder(body.order));

  const cases: Array<[string, Promise<string>, string]> = [
    ["unregistered key", agentAuth(otherKey, {action: "submit_order", subject: hash}), "agent_key_unknown"],
    ["different order", agentAuth(agentKey, {action: "submit_order", subject: `0x${"1".repeat(64)}`}), "agent_auth_mismatch"],
    ["wrong action", agentAuth(agentKey, {action: "signer_token", subject: hash}), "agent_auth_mismatch"],
    ["other agent", agentAuth(agentKey, {action: "submit_order", subject: hash, agentId: "agent-b"}), "agent_auth_mismatch"],
    ["expired", agentAuth(agentKey, {action: "submit_order", subject: hash, ttl: -1}), "agent_auth_expired"],
    ["too long", agentAuth(agentKey, {action: "submit_order", subject: hash, ttl: 3600}), "agent_auth_ttl_too_long"]
  ];
  for (const [name, headerPromise, code] of cases) {
    const response = await call("POST", "/api/agents/agent-a/perps/orders", body, undefined, {"x-nexora-agent-auth": await headerPromise});
    assert.equal(response.status, 403, name);
    assert.equal(codeOf(response), code, name);
  }
  const garbage = await call("POST", "/api/agents/agent-a/perps/orders", body, undefined, {"x-nexora-agent-auth": "not-json"});
  assert.equal(codeOf(garbage), "agent_auth_malformed");

  // A revoked key stops working.
  await store.updateStore((state) => {
    state.agentCredentials[0].revokedAt = new Date().toISOString();
  });
  const revoked = await call("POST", "/api/agents/agent-a/perps/orders", body, undefined, {"x-nexora-agent-auth": await agentAuth(agentKey, {action: "submit_order", subject: hash})});
  assert.equal(codeOf(revoked), "agent_key_unknown");
});

test("agents cannot approve their own orders", async () => {
  await setPolicy();
  const created = await submit({qty: "0.01"});
  const header = await agentAuth(agentKey, {action: "submit_order", subject: created.orderHash});
  const response = await call("POST", `/api/agents/agent-a/perps/orders/${created.id}/approve`, {}, undefined, {"x-nexora-agent-auth": header});
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /operatorAddress is required/);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function policyBody(overrides: Json = {}) {
  return {
    network: "testnet",
    allowedMarkets: ["btc-usd", "ETH-USD"],
    allowedOrderTypes: ["LIMIT"],
    maxOrderNotionalUsd: 2500,
    dailyNotionalLimitUsd: 5000,
    maxLeverage: 5,
    autoApproveUpToUsd: 100,
    subAccountLabel: "agent-a desk",
    accountIndex: null,
    notes: "testnet only",
    ...overrides
  };
}

async function setPolicy(overrides: Json = {}) {
  const response = await call("POST", "/api/agents/agent-a/perps/policy", {operatorAddress: operator.address, policy: policyBody(overrides)}, await session(operator));
  assert.equal(response.status, 200, errorOf(response));
  return response.body as Json;
}

function order(overrides: Json = {}) {
  orderCounter += 1;
  return {market: "BTC-USD", side: "BUY", type: "LIMIT", qty: "0.001", price: "60000", leverage: 2, timeInForce: "GTT", clientOrderId: `order-${orderCounter}`, ...overrides};
}

async function submit(overrides: Json = {}) {
  const response = await call("POST", "/api/agents/agent-a/perps/orders", {operatorAddress: operator.address, order: order(overrides)}, await session(operator));
  assert.equal(response.status, 201, errorOf(response));
  return response.body as Json;
}

async function agentAuth(account: Account, input: {action: string; subject: string; agentId?: string; ttl?: number}) {
  const message = {
    agentId: input.agentId ?? "agent-a",
    action: input.action,
    subject: input.subject,
    nonce: `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`,
    expiresAt: Math.floor(Date.now() / 1000) + (input.ttl ?? 120)
  };
  const signature = await account.signTypedData({
    domain: {name: "Nexora Agent Payments", version: "1"},
    types: {
      AgentPerpsRequest: [
        {name: "agentId", type: "string"},
        {name: "action", type: "string"},
        {name: "subject", type: "string"},
        {name: "nonce", type: "bytes32"},
        {name: "expiresAt", type: "uint64"}
      ]
    },
    primaryType: "AgentPerpsRequest",
    message: {...message, nonce: message.nonce as `0x${string}`, expiresAt: BigInt(message.expiresAt)}
  });
  return Buffer.from(JSON.stringify({message, signature})).toString("base64url");
}

function agentRecord(id: string, operatorAddress: string) {
  return {
    id,
    walletKind: "circle_developer",
    operatorAddress,
    arcName: null,
    address: "0x2222222222222222222222222222222222222222",
    circleWalletStatus: "ready",
    createdAt: new Date().toISOString(),
    policy: {dailyLimitUsdc: 1000, transactionCapUsdc: 100, contractAllowlist: [], recipientAllowlist: [], active: true}
  } as never;
}

function credential(agentId: string, key: string) {
  return {
    agentId,
    agentKey: key,
    operatorAddress: operator.address,
    expiresAt: Math.floor(Date.now() / 1000) + 86_400,
    nonce: `0x${"0".repeat(64)}`,
    signature: "0x",
    registeredAt: new Date().toISOString(),
    revokedAt: null
  };
}

async function session(account: Account) {
  const cached = sessions.get(account.address);
  if (cached) return cached;
  const nonceResponse = await backend.handleAppRequest({method: "POST", url: "/api/auth/nonce", body: {address: account.address}});
  const nonce = (nonceResponse.body as {nonce: string}).nonce;
  const signature = await account.signMessage({message: nonce});
  const authResponse = await backend.handleAppRequest({method: "POST", url: "/api/auth/verify", body: {address: account.address, nonce, signature}});
  const token = (authResponse.body as {token: string}).token;
  sessions.set(account.address, token);
  return token;
}

function call(method: string, url: string, body?: unknown, token?: string, headers: Record<string, string> = {}) {
  return backend.handleAppRequest({
    method,
    url,
    headers: {...(token ? {authorization: `Bearer ${token}`} : {}), ...headers},
    body: body as never
  });
}

function errorOf(response: {body?: unknown}) {
  return String((response.body as {error?: unknown} | undefined)?.error ?? "");
}

function codeOf(response: {body?: unknown}) {
  return String((response.body as {code?: unknown} | undefined)?.code ?? errorOf(response));
}
