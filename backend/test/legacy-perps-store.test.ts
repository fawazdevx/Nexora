import assert from "node:assert/strict";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

// The in-house Nexora Perps (V1/V2) code was removed. Store files written
// before the removal can still contain Perps V2 indexed events, indexer
// cursors and unknown legacy keys; loading them must keep working.

const legacyEvent = {
  id: "5042002:perpsV2Clearinghouse:0xabc:1",
  chainId: 5042002,
  contract: "perpsV2Clearinghouse",
  event: "FillSettled",
  address: "0x7777777777777777777777777777777777777777",
  blockNumber: 10,
  transactionHash: `0x${"a".repeat(64)}`,
  logIndex: 1,
  args: {marketId: `0x${"b".repeat(64)}`, quantity: "1", executionPrice: "100"},
  amountUsdc: 1,
  feeUsdc: 0.01,
  actor: "0x1111111111111111111111111111111111111111",
  counterparty: "0x2222222222222222222222222222222222222222",
  createdAt: new Date().toISOString()
};

const legacyCursor = {
  id: "5042002:perpsV2Clearinghouse:0x7777777777777777777777777777777777777777",
  chainId: 5042002,
  contract: "perpsV2Clearinghouse",
  address: "0x7777777777777777777777777777777777777777",
  lastBlock: 10,
  updatedAt: new Date().toISOString()
};

let tempDir = "";

test.before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "nexora-legacy-perps-store-"));
  const storePath = join(tempDir, "store.json");
  process.env.DATABASE_URL = "";
  process.env.NEXORA_STORE_PATH = storePath;
  await writeFile(storePath, JSON.stringify({
    agents: [],
    services: [],
    payments: [],
    indexedEvents: [legacyEvent],
    indexerCursors: [legacyCursor],
    // Unknown legacy key from an older build.
    perpsV2Orders: [{orderHash: `0x${"c".repeat(64)}`}]
  }));
});

test.after(async () => {
  await rm(tempDir, {recursive: true, force: true});
});

test("a store file with legacy Perps V2 data still loads and serves analytics", async () => {
  const {readStore} = await import("../src/store.js");
  const {indexedAnalytics} = await import("../src/indexer/arc.js");
  const store = await readStore();
  assert.ok(Array.isArray(store.agents));
  assert.ok(Array.isArray(store.indexedEvents));

  const analytics = await indexedAnalytics();
  // Legacy perps events never count toward marketplace or escrow totals.
  assert.equal(analytics.summary.marketplaceSettlements, 0);
  assert.equal(analytics.summary.marketplaceGrossUsdc, 0);
});

test("the removed Perps API routes are gone", async () => {
  const {handleAppRequest} = await import("../src/router.js");
  for (const [method, url] of [
    ["GET", "/api/perps/v2/readiness"],
    ["POST", "/api/perps/v2/orders"],
    ["POST", "/api/agents/agent-1/perps"]
  ] as const) {
    const response = await handleAppRequest({method, url, body: {}});
    assert.equal(response.status, 404, `${method} ${url} should no longer be routed`);
  }
});
