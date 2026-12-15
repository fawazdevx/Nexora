import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test, {mock} from "node:test";
import {privateKeyToAccount} from "viem/accounts";

// POST /api/x402/authorize and POST /api/x402/settle act for an operator's
// agent (policy budget, and for settle the agent's Circle wallet). Only a
// wallet session for that agent's operator may call them, even when the
// local-development unsigned-auth opt-out is enabled.

const victim = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const attacker = privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba");
const agentWallet = "0x2222222222222222222222222222222222222222";
const publisher = "0x3333333333333333333333333333333333333333";
const treasury = "0x4444444444444444444444444444444444444444";
const ledger = "0x5555555555555555555555555555555555555555";
const usdc = "0x6666666666666666666666666666666666666666";

let tempDir = "";
let backend: typeof import("../src/router.js");
let store: typeof import("../src/store.js");
let hashCounter = 0;

test.before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "nexora-x402-agent-auth-"));
  process.env.DATABASE_URL = "";
  process.env.NEXORA_STORE_PATH = join(tempDir, "store.json");
  process.env.NEXORA_AUTH_SECRET = "x402-agent-auth-test-secret";
  // Even with the dev opt-out on, agent payment routes must stay strict.
  process.env.NEXORA_ALLOW_UNSIGNED_AUTH = "true";
  process.env.NEXORA_REQUIRE_SIGNED_AUTH = "";
  // Never reach a real Circle account from this test.
  process.env.CIRCLE_API_KEY = "";
  process.env.CIRCLE_ENTITY_SECRET = "";
  process.env.X402_LEDGER_ADDRESS = ledger;
  process.env.TREASURY_ADDRESS = treasury;
  process.env.USDC_ADDRESS = usdc;

  const realViem = await import("viem");
  mock.module("viem", {
    exports: {
      ...realViem,
      createPublicClient: () => ({
        readContract: async () => treasury,
        getTransactionReceipt: async () => ({logs: []})
      })
    }
  });

  backend = await import("../src/router.js");
  store = await import("../src/store.js");
});

test.beforeEach(async () => {
  await store.updateStore((state) => {
    state.agents = [agentRecord("victim-agent", victim.address), agentRecord("victim-agent-2", victim.address), agentRecord("attacker-agent", attacker.address)];
    state.services = [serviceRecord(), {...(serviceRecord() as object), id: "svc-offchain", chainServiceId: undefined, endpointHash: "0x" + "1".repeat(64)} as never];
    state.payments = [];
    state.notifications = [];
  });
});

test.after(async () => {
  await rm(tempDir, {recursive: true, force: true});
});

test("authorize: an unauthenticated caller cannot authorize for another operator's agent", async () => {
  const response = await authorize({payer: victim.address, agentId: "victim-agent"});
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /payer authentication required/);
  assert.equal(await paymentCount(), 0);
});

test("authorize: an unauthenticated caller cannot authorize as another operator address", async () => {
  const response = await authorize({payer: victim.address});
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /payer authentication required/);
  assert.equal(await paymentCount(), 0);
});

test("authorize: a different operator's session cannot pay as the victim", async () => {
  const response = await authorize({payer: victim.address, agentId: "victim-agent"}, await tokenFor(attacker));
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /payer authentication required/);
  assert.equal(await paymentCount(), 0);
});

test("authorize: a different operator cannot use the victim's agentId with their own payer", async () => {
  const response = await authorize({payer: attacker.address, agentId: "victim-agent"}, await tokenFor(attacker));
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /agent operator/);
  assert.equal(await paymentCount(), 0);
});

test("authorize: the agent's operator can authorize", async () => {
  const response = await authorize({payer: victim.address, agentId: "victim-agent"}, await tokenFor(victim));
  assert.equal(response.status, 200, errorOf(response));
  const payments = (await store.readStore()).payments;
  assert.equal(payments.length, 1);
  assert.equal(payments[0]?.agentId, "victim-agent");
});

test("settle: an unauthenticated caller cannot trigger an agent Circle-wallet settlement", async () => {
  const authorizationId = await authorizedPayment();
  const response = await settle({authorizationId, agentId: "victim-agent"});
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /operatorAddress authentication required/);
});

test("settle: a different operator cannot settle with the victim's agent", async () => {
  const authorizationId = await authorizedPayment();
  const response = await settle({authorizationId, agentId: "victim-agent"}, await tokenFor(attacker));
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /operatorAddress authentication required/);
});

test("settle: a different operator cannot settle the victim's payment with their own agent", async () => {
  const authorizationId = await authorizedPayment();
  const response = await settle({authorizationId, agentId: "attacker-agent"}, await tokenFor(attacker));
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /authentication required|agent/);
  assert.doesNotMatch(errorOf(response), /Circle/);
});

test("settle: the operator cannot settle a payment with an agent it was not authorized for", async () => {
  const authorizationId = await authorizedPayment();
  const response = await settle({authorizationId, agentId: "victim-agent-2"}, await tokenFor(victim));
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /authorized for a different agent/);
});

test("settle: the agent's operator passes authentication and reaches the Circle settlement step", async () => {
  const authorizationId = await authorizedPayment();
  const response = await settle({authorizationId, agentId: "victim-agent"}, await tokenFor(victim));
  // No Circle API key is configured, so the Circle step fails after auth.
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /Circle API key is required/);
});

test("settle (no agent): an unauthenticated caller cannot mark an off-chain payment settled", async () => {
  const authorizationId = await authorizedPayment("svc-offchain");
  const response = await settle({authorizationId});
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /payer authentication required/);
  assert.equal(await paymentStatus(authorizationId), "authorized");
});

test("settle (no agent): a different operator cannot settle the victim's payment", async () => {
  const authorizationId = await authorizedPayment("svc-offchain");
  const response = await settle({authorizationId}, await tokenFor(attacker));
  assert.equal(response.status, 400);
  assert.match(errorOf(response), /payer authentication required/);
  assert.equal(await paymentStatus(authorizationId), "authorized");
});

test("settle (no agent): the payer can settle its own off-chain payment", async () => {
  const authorizationId = await authorizedPayment("svc-offchain");
  const response = await settle({authorizationId}, await tokenFor(victim));
  assert.equal(response.status, 200, errorOf(response));
  assert.equal(await paymentStatus(authorizationId), "settled");
});

function agentRecord(id: string, operatorAddress: string) {
  return {
    id,
    operatorAddress,
    arcName: id,
    address: agentWallet,
    circleWalletStatus: "ready",
    circleWalletSetId: null,
    circleWalletId: null,
    circleAccountType: null,
    settlementMode: null,
    chainWallets: [],
    createdAt: new Date().toISOString(),
    policy: {
      dailyLimitUsdc: 100,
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

function nextRequestHash() {
  hashCounter += 1;
  return `0x${hashCounter.toString(16).padStart(64, "0")}`;
}

async function tokenFor(account: typeof victim) {
  const nonceResponse = await backend.handleAppRequest({method: "POST", url: "/api/auth/nonce", body: {address: account.address}});
  const nonce = (nonceResponse.body as {nonce: string}).nonce;
  const signature = await account.signMessage({message: nonce});
  const authResponse = await backend.handleAppRequest({method: "POST", url: "/api/auth/verify", body: {address: account.address, nonce, signature}});
  return (authResponse.body as {token: string}).token;
}

function authorize(body: {payer: string; agentId?: string; serviceId?: string}, token?: string) {
  return backend.handleAppRequest({
    method: "POST",
    url: "/api/x402/authorize",
    headers: token ? {authorization: `Bearer ${token}`} : {},
    body: {serviceId: "svc-x402", requestHash: nextRequestHash(), units: 1, ...body}
  });
}

function settle(body: {authorizationId: string; agentId?: string}, token?: string) {
  return backend.handleAppRequest({
    method: "POST",
    url: "/api/x402/settle",
    headers: token ? {authorization: `Bearer ${token}`} : {},
    body
  });
}

async function authorizedPayment(serviceId = "svc-x402") {
  const response = await authorize({payer: victim.address, agentId: "victim-agent", serviceId}, await tokenFor(victim));
  assert.equal(response.status, 200, errorOf(response));
  return (response.body as {authorizationId: string}).authorizationId;
}

async function paymentStatus(authorizationId: string) {
  return (await store.readStore()).payments.find((payment) => payment.authorizationId === authorizationId)?.status;
}

async function paymentCount() {
  return (await store.readStore()).payments.length;
}

function errorOf(response: {body?: unknown}) {
  return String((response.body as {error?: unknown} | undefined)?.error ?? "");
}
