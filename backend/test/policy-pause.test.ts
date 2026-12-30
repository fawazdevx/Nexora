import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

const tempDirectory = await mkdtemp(join(tmpdir(), "nexora-policy-pause-"));
const policyRegistry = "0x4444444444444444444444444444444444444444";
const operatorAddress = "0x7777777777777777777777777777777777777777";

process.env.DATABASE_URL = "";
process.env.NEXORA_STORE_PATH = join(tempDirectory, "store.json");
process.env.CIRCLE_API_KEY = "";
// Exercises the pause flag, not auth: opt into the local-dev unsigned mode.
process.env.NEXORA_ALLOW_UNSIGNED_AUTH = "true";
process.env.BOTCHAIN_TESTNET_CHAIN_ID = "";
process.env.BOTCHAIN_TESTNET_POLICY_REGISTRY_ADDRESS = policyRegistry;

const [{handleAppRequest}, {readStore}] = await Promise.all([
  import("../src/router.js"),
  import("../src/store.js")
]);

test.after(async () => {
  await rm(tempDirectory, {recursive: true, force: true});
});

async function createWallet() {
  const response = await handleAppRequest({
    method: "POST",
    url: "http://localhost/api/agents/external-eoa",
    body: {operatorAddress, chainId: 968, policyRegistry}
  });
  assert.equal(response.status, 200);
  return (response.body as {id: string}).id;
}

function savePolicy(agentId: string, extra: Record<string, unknown> = {}) {
  return handleAppRequest({
    method: "POST",
    url: `http://localhost/api/agents/${encodeURIComponent(agentId)}/policies`,
    body: {
      operatorAddress,
      chainId: 968,
      dailyLimitUsdc: 100,
      transactionCapUsdc: 10,
      contractAllowlist: [],
      recipientAllowlist: [],
      ...extra
    }
  });
}

async function isActive(agentId: string) {
  const store = await readStore();
  return store.agents.find((agent) => agent.id === agentId)?.policy.active;
}

test("a policy save with active false pauses the agent, and active true resumes it", async () => {
  const agentId = await createWallet();

  const paused = await savePolicy(agentId, {active: false});
  assert.equal(paused.status, 200);
  assert.equal(await isActive(agentId), false);

  const resumed = await savePolicy(agentId, {active: true});
  assert.equal(resumed.status, 200);
  assert.equal(await isActive(agentId), true);
});

test("a policy save without active keeps the old behaviour and activates the agent", async () => {
  const agentId = await createWallet();
  await savePolicy(agentId, {active: false});
  const response = await savePolicy(agentId);
  assert.equal(response.status, 200);
  assert.equal(await isActive(agentId), true);
});

test("a non-boolean active value is rejected and leaves the agent unchanged", async () => {
  const agentId = await createWallet();
  await savePolicy(agentId, {active: false});
  const response = await savePolicy(agentId, {active: "no"});
  assert.equal(response.status, 400);
  assert.match((response.body as {error?: string}).error ?? "", /active must be true or false/);
  assert.equal(await isActive(agentId), false);
});

test("pausing works without a premium plan, even when the policy has premium limits", async () => {
  const agentId = await createWallet();
  const premium = {policyV2: {weeklyLimitUsdc: 200, monthlyLimitUsdc: 0, maxUnitsPerRequest: 0, cooldownSeconds: 0, expiresAt: null, serviceAllowlist: [], requireOnchainPolicy: false}};

  const paused = await savePolicy(agentId, {...premium, active: false});
  assert.equal(paused.status, 200);
  assert.equal(await isActive(agentId), false);

  // Resuming with premium limits still needs the plan.
  const resumed = await savePolicy(agentId, {...premium, active: true});
  assert.equal(resumed.status, 402);
  assert.equal(await isActive(agentId), false);
});

test("pausing and resuming with unchanged limits keeps the onchain policy record", async () => {
  const agentId = await createWallet();
  const txHash = `0x${"ef".repeat(32)}`;
  assert.equal((await savePolicy(agentId, {txHash})).status, 200);

  const deployments = async () => {
    const store = await readStore();
    return store.agents.find((agent) => agent.id === agentId)?.policy.deployments?.map((item) => item.txHash);
  };
  assert.deepEqual(await deployments(), [txHash]);

  assert.equal((await savePolicy(agentId, {active: false, txHash: null})).status, 200);
  assert.deepEqual(await deployments(), [txHash]);
  assert.equal((await savePolicy(agentId, {active: true, txHash: null})).status, 200);
  assert.deepEqual(await deployments(), [txHash]);
});
