import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

process.env.DATABASE_URL = "";
process.env.USDC_ADDRESS = "";
process.env.TREASURY_ADDRESS = "";

const tempDir = await mkdtemp(join(tmpdir(), "nexora-revenue-"));
process.env.NEXORA_STORE_PATH = join(tempDir, "store.json");

const [{handleAppRequest}, {recordRevenue}] = await Promise.all([
  import("../src/router.js"),
  import("../src/store.js")
]);

test.after(async () => {
  await rm(tempDir, {recursive: true, force: true});
});

test("revenue dashboard separates SDK settlement fees, swap fees, listing fees, and hosted usage", async () => {
  await recordRevenue({
    source: "sdk_settlement_fee",
    kind: "revenue",
    status: "settled",
    payer: "0x1111111111111111111111111111111111111111",
    seller: "0x3333333333333333333333333333333333333333",
    grossUsdc: 100,
    feeUsdc: 2,
    netUsdc: 98,
    feeBps: 200,
    chainId: 5042002,
    txHash: `0x${"a".repeat(64)}`,
    token: "USDC",
    metadata: {network: "arc-testnet"}
  });
  await recordRevenue({
    source: "swap_fee",
    kind: "revenue",
    status: "settled",
    payer: "0x1111111111111111111111111111111111111111",
    seller: "0x9999999999999999999999999999999999999999",
    grossUsdc: 0.5,
    feeUsdc: 0.5,
    netUsdc: 0.5,
    feeBps: 50,
    chainId: 5042002,
    txHash: `0x${"b".repeat(64)}`,
    token: "USDC",
    venue: "example-router"
  });
  await recordRevenue({
    source: "listing_fee",
    kind: "revenue",
    status: "settled",
    payer: "0x3333333333333333333333333333333333333333",
    seller: "0x9999999999999999999999999999999999999999",
    grossUsdc: 15,
    feeUsdc: 15,
    netUsdc: 15,
    feeBps: 0,
    chainId: 5042002,
    txHash: `0x${"c".repeat(64)}`,
    token: "USDC",
    metadata: {tier: "featured"}
  });
  await recordRevenue({
    source: "hosted_facilitator_usage",
    kind: "usage",
    status: "recorded",
    payer: "0x1111111111111111111111111111111111111111",
    seller: "0x3333333333333333333333333333333333333333",
    grossUsdc: 4,
    feeUsdc: 0,
    netUsdc: 4,
    feeBps: 0,
    chainId: 5042002,
    token: "USDC",
    metadata: {action: "verify"}
  });

  const response = await handleAppRequest({
    method: "GET",
    url: "/api/revenue"
  });

  assert.equal(response.status, 200);
  const body = response.body as {
    summary: {
      totalPlatformRevenueUsdc: number;
      sdkSettlementFeesUsdc: number;
      sdkSettlementGrossUsdc: number;
      swapFeesUsdc: number;
      listingFeesUsdc: number;
      hostedFacilitatorUsageCount: number;
    };
    bySource: Array<{source: string; revenueUsdc: number; amountUsdc: number; kind: string; count: number}>;
  };

  assert.equal(body.summary.sdkSettlementFeesUsdc, 2);
  assert.equal(body.summary.sdkSettlementGrossUsdc, 100);
  assert.equal(body.summary.swapFeesUsdc, 0.5);
  assert.equal(body.summary.listingFeesUsdc, 15);
  assert.equal(body.summary.hostedFacilitatorUsageCount, 1);
  assert.equal(body.summary.totalPlatformRevenueUsdc, 17.5);

  const hosted = body.bySource.find((row) => row.source === "hosted facilitator usage");
  assert.equal(hosted?.kind, "usage");
  assert.equal(hosted?.amountUsdc, 4);
  assert.equal(hosted?.revenueUsdc, 0);
});
