import assert from "node:assert/strict";
import test from "node:test";
import {platformStats, recordSwap, SWAP_ROUTERS, type SwapTransaction} from "../src/stats/platform.js";
import type {StoreShape} from "../src/store.js";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const day = (offset: number) => new Date(NOW - offset * 86_400_000).toISOString();
const USDC = "0x3600000000000000000000000000000000000000";
const EURC = "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const wallet = "0x1111111111111111111111111111111111111111";
const peachRouter = Object.entries(SWAP_ROUTERS).find(([, venue]) => venue === "Peach")![0];

function topic(address: string) {
  return `0x${address.slice(2).toLowerCase().padStart(64, "0")}` as `0x${string}`;
}

function transfer(token: string, from: string, to: string, amount: number) {
  return {address: token, topics: [TRANSFER, topic(from), topic(to)] as `0x${string}`[], data: `0x${BigInt(Math.round(amount * 1e6)).toString(16).padStart(64, "0")}` as `0x${string}`};
}

function swapTx(overrides: Partial<SwapTransaction> = {}): SwapTransaction {
  return {
    status: "success",
    from: wallet,
    to: peachRouter,
    blockTimestamp: Math.floor(NOW / 1000),
    logs: [transfer(USDC, wallet, peachRouter, 25), transfer(EURC, peachRouter, wallet, 21.3)],
    ...overrides
  };
}

function emptyStore(): StoreShape {
  return {
    agents: [], services: [], payments: [], paymentIntents: [], automationRecipes: [], automationRuns: [], earnActivations: [],
    earnOptimizerRuns: [], subscriptions: [], escrows: [], escrowReminderRuns: [], notifications: [], notificationPreferences: [],
    emailVerificationChallenges: [], notificationDeliveries: [], facilitatorEvents: [], revenueRecords: [], indexedEvents: [],
    indexerCursors: [], approvalRequests: [], agentCredentials: [], agentMandates: [], spendEnvelopeNonces: [],
    extendedPerpsPolicies: [], extendedPerpsOrders: [], swapRecords: []
  } as StoreShape;
}

function agent(id: string, operator: string, createdAt: string, extra: Record<string, unknown> = {}) {
  return {
    id, operatorAddress: operator, arcName: null, address: `0x${id.padStart(40, "0")}`, circleWalletStatus: "ready", createdAt,
    policy: {dailyLimitUsdc: 10, transactionCapUsdc: 1, contractAllowlist: [], recipientAllowlist: [], active: true, txHash: null},
    ...extra
  } as StoreShape["agents"][number];
}

function payment(id: string, status: StoreShape["payments"][number]["status"], amount: number, at: string, publisher = "0xpub1") {
  return {id, serviceId: "s1", serviceName: "data", payer: wallet, publisherAddress: publisher, amountUsdc: amount, units: 1, requestHash: id, status, createdAt: at, settledAt: status === "settled" ? at : null} as StoreShape["payments"][number];
}

test("totals count agents, operators, payments, services, builders and Earn, without addresses", () => {
  const store = emptyStore();
  store.agents = [
    agent("a1", "0xOpA", day(0)),
    agent("a2", "0xopa", day(1), {policy: {dailyLimitUsdc: 5, transactionCapUsdc: 1, contractAllowlist: [], recipientAllowlist: [], active: false, txHash: null}}),
    agent("a3", "0xOpB", day(40)),
    agent("a4", "0xOpC", day(2), {archivedAt: day(1)}),
    agent("e1", "0xOpD", day(3), {walletKind: "external_eoa"})
  ];
  store.payments = [
    payment("p1", "settled", 2.5, day(0)),
    payment("p2", "settled", 1.25, day(1), "0xpub2"),
    payment("p3", "policy_blocked", 9, day(1)),
    payment("p4", "failed", 3, day(2)),
    payment("p5", "settled", 4, day(45))
  ];
  store.services = [
    {id: "s1", chainServiceId: 1, publisherAddress: "0xPub1", name: "a", endpointHash: "h1", pricePerUnitUsdc: 1, manifest: {} as never, active: true, featured: false, createdAt: day(5)},
    {id: "s2", chainServiceId: 2, publisherAddress: "0xpub1", name: "b", endpointHash: "h2", pricePerUnitUsdc: 1, manifest: {} as never, active: true, featured: false, createdAt: day(5)},
    {id: "s3", chainServiceId: null, publisherAddress: "0xpub9", name: "draft", endpointHash: "h3", pricePerUnitUsdc: 1, manifest: {} as never, active: true, featured: false, createdAt: day(5)}
  ];
  store.indexedEvents = [
    {id: "i1", chainId: 5042002, contract: "saveEarnVault", event: "Deposited", address: "0x", blockNumber: 1, blockTimestamp: Math.floor(NOW / 1000), transactionHash: "0x1", logIndex: 0, args: {}, amountUsdc: 100, createdAt: day(0)},
    {id: "i2", chainId: 5042002, contract: "saveEarnVault", event: "Withdrawn", address: "0x", blockNumber: 2, transactionHash: "0x2", logIndex: 0, args: {}, amountUsdc: 40, createdAt: day(0)}
  ];

  const stats = platformStats(store, NOW);

  // Archived agents still count as created, but not as active; external wallets are counted apart.
  assert.equal(stats.agents.created, 4);
  assert.equal(stats.agents.active, 2);
  assert.equal(stats.agents.operators, 3);
  assert.equal(stats.agents.externalWallets, 1);
  assert.equal(stats.payments.settledCount, 3);
  assert.equal(stats.payments.volumeUsdc, 7.75);
  assert.equal(stats.payments.blockedCount, 1);
  assert.equal(stats.services.live, 2);
  assert.equal(stats.services.builders, 1);
  assert.equal(stats.services.earningBuilders, 2);
  assert.equal(stats.earn.depositVolumeUsdc, 100);
  assert.equal(stats.earn.withdrawalVolumeUsdc, 40);

  // 30 daily points, oldest first, ending today; older activity stays out of the series.
  assert.equal(stats.daily.length, 30);
  assert.equal(stats.daily.at(-1)?.date, "2026-12-30");
  assert.deepEqual(stats.daily.at(-1), {date: "2026-12-30", agentsCreated: 1, paymentVolumeUsdc: 2.5, payments: 1, swapVolumeUsdc: 0});
  assert.equal(stats.daily.reduce((sum, point) => sum + point.agentsCreated, 0), 3);

  assert.doesNotMatch(JSON.stringify(stats), /0x(opa|opb|pub1|1111)/i);
});

test("a verified swap through a Nexora route is counted once, by its USDC side", async () => {
  const store = emptyStore();
  const txHash = `0x${"ab".repeat(32)}`;
  const first = await recordSwap(store, {txHash, wallet}, async () => swapTx(), NOW);
  assert.equal(first.recorded, true);
  assert.equal(first.venue, "Peach");
  assert.equal(first.volumeUsdc, 25);

  const again = await recordSwap(store, {txHash: txHash.toUpperCase().replace("0X", "0x"), wallet}, async () => swapTx(), NOW);
  assert.equal(again.recorded, false);
  assert.equal(store.swapRecords.length, 1);

  const stats = platformStats(store, NOW);
  assert.equal(stats.swaps.count, 1);
  assert.equal(stats.swaps.volumeUsdc, 25);
  assert.equal(stats.daily.at(-1)?.swapVolumeUsdc, 25);
});

test("a swap into USDC counts the USDC received", async () => {
  const store = emptyStore();
  const result = await recordSwap(store, {txHash: `0x${"cd".repeat(32)}`, wallet}, async () => swapTx({
    logs: [transfer(EURC, wallet, peachRouter, 10), transfer(USDC, peachRouter, wallet, 11.62)]
  }), NOW);
  assert.equal(result.volumeUsdc, 11.62);
});

test("swaps that failed, went elsewhere, or were sent by another wallet are refused", async () => {
  const store = emptyStore();
  const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
  await assert.rejects(recordSwap(store, {txHash: hash(1), wallet}, async () => swapTx({status: "reverted"}), NOW), /did not succeed/);
  await assert.rejects(recordSwap(store, {txHash: hash(2), wallet}, async () => swapTx({to: "0x9999999999999999999999999999999999999999"}), NOW), /not a Nexora swap route/);
  await assert.rejects(recordSwap(store, {txHash: hash(3), wallet: "0x2222222222222222222222222222222222222222"}, async () => swapTx(), NOW), /sent by another wallet/);
  await assert.rejects(recordSwap(store, {txHash: "0x1234", wallet}, async () => swapTx(), NOW), /txHash/);
  assert.equal(store.swapRecords.length, 0);
});

test("volume since launch combines payment records, onchain settlements and the facilitator, without counting twice", () => {
  const store = emptyStore();
  const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
  store.agents = [agent("a1", "0xOpA", day(0), {address: "0xaaaa000000000000000000000000000000000001", chainWallets: [
    {chainId: 5042002, chain: "Arc", address: "0xaaaa000000000000000000000000000000000001"},
    {chainId: 84532, chain: "Base", address: "0xaaaa000000000000000000000000000000000002"}
  ]})];
  store.payments = [
    {...payment("p1", "settled", 2, day(0)), grossAmountUsdc: 2.04, txHash: tx(1), requestHash: "0xreq1"},
    {...payment("p2", "settled", 1, day(1)), txHash: null, requestHash: "0xreq2"}
  ];
  const settledEvent = (id: string, txHash: string, requestHash: string, amount: number, at: number) => ({
    id, chainId: 5042002, contract: "x402Ledger" as const, event: "AgentRequestSettled", address: "0x", blockNumber: 1, blockTimestamp: Math.floor((NOW - at * 86_400_000) / 1000),
    transactionHash: txHash, logIndex: 0, args: {requestHash}, amountUsdc: amount, createdAt: day(at)
  });
  store.indexedEvents = [
    settledEvent("i1", tx(1), "0xreq1", 2.04, 0), // same as p1: not counted again
    settledEvent("i2", tx(9), "0xREQ2", 1, 1), // same request as p2: not counted again
    settledEvent("i3", tx(3), "0xreq3", 10, 2), // only onchain: counted
    {id: "r1", chainId: 5042002, contract: "policyRegistry", event: "AgentRegistered", address: "0x", blockNumber: 1, transactionHash: tx(20), logIndex: 0,
      args: {agentWallet: "0xAAAA000000000000000000000000000000000002", operator: "0xopa"}, createdAt: day(5)},
    {id: "r2", chainId: 5042002, contract: "policyRegistry", event: "AgentRegistered", address: "0x", blockNumber: 1, transactionHash: tx(21), logIndex: 0,
      args: {agentWallet: "0xbbbb000000000000000000000000000000000009", operator: "0xopz"}, createdAt: day(50)}
  ];
  store.facilitatorEvents = [
    {id: "f1", kind: "settle", status: "success", payer: "0x1", payTo: "0x2", network: "eip155:5042002", asset: "usdc", amountUsdc: 5, requestHash: "0xf1", txHash: tx(5), reason: null, createdAt: day(0)},
    {id: "f2", kind: "settle", status: "success", payer: "0x1", payTo: "0x2", network: "eip155:5042002", asset: "usdc", amountUsdc: 3, requestHash: "0xf2", txHash: tx(3), reason: null, createdAt: day(2)}, // same tx as i3
    {id: "f3", kind: "settle", status: "failed", payer: "0x1", payTo: "0x2", network: "eip155:5042002", asset: "usdc", amountUsdc: 50, requestHash: "0xf3", txHash: null, reason: "x", createdAt: day(0)},
    {id: "f4", kind: "verify", status: "success", payer: "0x1", payTo: "0x2", network: "eip155:5042002", asset: "usdc", amountUsdc: 50, requestHash: "0xf4", txHash: null, reason: null, createdAt: day(0)}
  ] as StoreShape["facilitatorEvents"];
  store.escrows = [
    {id: "e1", creatorAddress: "0x1", counterpartyAddress: "0x2", title: "t", description: "d", amountUsdc: 40, performanceBondUsdc: 0, platformFeeBps: 100, platformFeeUsdc: 0.4, counterpartyNetUsdc: 39.6, status: "released", createdAt: day(3), releasedAt: day(1)},
    {id: "e2", creatorAddress: "0x1", counterpartyAddress: "0x2", title: "t", description: "d", amountUsdc: 99, performanceBondUsdc: 0, platformFeeBps: 100, platformFeeUsdc: 1, counterpartyNetUsdc: 98, status: "funded", createdAt: day(3)}
  ] as StoreShape["escrows"];

  const stats = platformStats(store, NOW);

  assert.equal(stats.payments.settledCount, 4);
  assert.equal(stats.payments.volumeUsdc, 18.04);
  assert.deepEqual(stats.payments.bySource, {nexoraUsdc: 3.04, onchainOnlyUsdc: 10, facilitatorUsdc: 5});
  assert.equal(stats.escrow.releasedUsdc, 40);
  assert.equal(stats.escrow.releasedCount, 1);

  // Wallets: one per chain. Onchain registrations add agents Nexora's records don't hold.
  assert.equal(stats.agents.wallets, 2);
  assert.equal(stats.agents.created, 2);
  assert.equal(stats.agents.operators, 2);
  assert.equal(stats.daily.at(-1)?.paymentVolumeUsdc, 7.04);
});
