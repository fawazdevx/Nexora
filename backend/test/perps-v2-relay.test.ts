import assert from "node:assert/strict";
import test from "node:test";

const {handleAppRequest} = await import("../src/router.js");
const {perpsV2WalletFee} = await import("../src/indexer/arc.js");
const {validatePerpV2Wiring} = await import("../src/perps/v2/readiness.js");

function validPerpV2Wiring() {
  const expected = {
    usdc: "0x3600000000000000000000000000000000000000",
    policyRegistry: "0x0000000000000000000000000000000000000001",
    marketRegistry: "0x0000000000000000000000000000000000000002",
    oracle: "0x0000000000000000000000000000000000000003",
    collateral: "0x0000000000000000000000000000000000000004",
    insuranceFund: "0x0000000000000000000000000000000000000005",
    clearinghouse: "0x0000000000000000000000000000000000000006",
    orderSettlement: "0x0000000000000000000000000000000000000007",
    liquidationEngine: "0x0000000000000000000000000000000000000008",
    oracleReporter: "0x0000000000000000000000000000000000000009"
  };
  const owner = "0x0000000000000000000000000000000000000010";
  const guardian = "0x0000000000000000000000000000000000000011";
  const observed = {
    tokenAddress: expected.usdc,
    tokenDecimals: 6,
    registryOwner: owner,
    registryGuardian: guardian,
    oracleOwner: owner,
    oracleRegistry: expected.marketRegistry,
    oracleReporter: expected.oracleReporter,
    collateralOwner: owner,
    collateralUsdc: expected.usdc,
    collateralClearinghouse: expected.clearinghouse,
    collateralWiringLocked: true,
    insuranceOwner: owner,
    insuranceUsdc: expected.usdc,
    insuranceCollateral: expected.collateral,
    insuranceClearinghouse: expected.clearinghouse,
    insuranceWiringLocked: true,
    clearinghouseOwner: owner,
    clearinghouseGuardian: guardian,
    clearinghouseRegistry: expected.marketRegistry,
    clearinghouseOracle: expected.oracle,
    clearinghouseCollateral: expected.collateral,
    clearinghouseInsuranceFund: expected.insuranceFund,
    clearinghousePolicyRegistry: expected.policyRegistry,
    clearinghouseSettlement: expected.orderSettlement,
    settlementOwner: owner,
    settlementRegistry: expected.marketRegistry,
    settlementFillExecutor: expected.clearinghouse,
    settlementLiquidationEngine: expected.liquidationEngine,
    liquidationSettlement: expected.orderSettlement
  };
  return {expected, observed};
}

test("Perps V2 readiness accepts only the expected locked Arc USDC wiring", () => {
  assert.deepEqual(validatePerpV2Wiring(validPerpV2Wiring()), []);
});

test("Perps V2 readiness reports custody, token, policy, and role wiring faults", () => {
  const wiring = validPerpV2Wiring();
  wiring.observed.collateralClearinghouse = wiring.expected.liquidationEngine;
  wiring.observed.insuranceWiringLocked = false;
  wiring.observed.tokenDecimals = 18;
  wiring.observed.clearinghousePolicyRegistry = wiring.expected.oracle;
  wiring.observed.oracleReporter = wiring.observed.registryOwner;

  const issues = validatePerpV2Wiring(wiring);
  assert.ok(issues.some((issue) => issue.includes("Collateral clearinghouse")));
  assert.ok(issues.includes("Insurance-fund wiring is not locked"));
  assert.ok(issues.includes("USDC decimals are 18; expected 6"));
  assert.ok(issues.some((issue) => issue.includes("Policy registry")));
  assert.ok(issues.includes("Owner, risk guardian, and oracle reporter must use distinct addresses"));
});

test("Perps V2 activity reports only the connected trader's fill fee", () => {
  const event = {
    id: "arc:tx:1",
    chainId: 5042002,
    contract: "perpsV2Clearinghouse" as const,
    event: "FillSettled",
    address: "0x0000000000000000000000000000000000000001",
    blockNumber: 1,
    transactionHash: `0x${"1".repeat(64)}`,
    logIndex: 0,
    args: {traderA: "0x0000000000000000000000000000000000000002", traderB: "0x0000000000000000000000000000000000000003", feeA: "10000", feeB: "20000"},
    actor: "0x0000000000000000000000000000000000000002",
    counterparty: "0x0000000000000000000000000000000000000003",
    createdAt: new Date(0).toISOString()
  };
  assert.equal(perpsV2WalletFee(event, "0x0000000000000000000000000000000000000002"), 0.01);
  assert.equal(perpsV2WalletFee(event, "0x0000000000000000000000000000000000000003"), 0.02);
});

test("Perps V2 activity distinguishes liquidation penalties from liquidator rewards", () => {
  const event = {
    id: "arc:tx:2",
    chainId: 5042002,
    contract: "perpsV2Clearinghouse" as const,
    event: "LiquidationSettled",
    address: "0x0000000000000000000000000000000000000001",
    blockNumber: 2,
    transactionHash: `0x${"2".repeat(64)}`,
    logIndex: 0,
    args: {liquidatee: "0x0000000000000000000000000000000000000002", liquidator: "0x0000000000000000000000000000000000000003", penalty: "1000000", liquidatorReward: "400000"},
    actor: "0x0000000000000000000000000000000000000002",
    counterparty: "0x0000000000000000000000000000000000000003",
    createdAt: new Date(0).toISOString()
  };
  assert.equal(perpsV2WalletFee(event, "0x0000000000000000000000000000000000000002"), 1);
  assert.equal(perpsV2WalletFee(event, "0x0000000000000000000000000000000000000003"), 0.4);
});

test("Perps V2 book route validates the market id before touching storage", async () => {
  const response = await handleAppRequest({
    method: "GET",
    url: "/api/perps/v2/book?marketId=not-a-bytes32",
    host: "localhost"
  });
  assert.equal(response.status, 400);
  assert.match(String((response.body as {error?: unknown}).error ?? ""), /marketId must be bytes32/);
});

test("Perps V2 activity route validates wallet and bounded limit", async () => {
  const badWallet = await handleAppRequest({
    method: "GET",
    url: "/api/perps/v2/activity?wallet=not-an-address",
    host: "localhost"
  });
  assert.equal(badWallet.status, 400);
  assert.match(String((badWallet.body as {error?: unknown}).error ?? ""), /wallet must be a valid EVM address/);

  const badLimit = await handleAppRequest({
    method: "GET",
    url: "/api/perps/v2/activity?wallet=0x0000000000000000000000000000000000000001&limit=101",
    host: "localhost"
  });
  assert.equal(badLimit.status, 400);
  assert.match(String((badLimit.body as {error?: unknown}).error ?? ""), /limit must be a positive integer/);
});

test("Perps V2 signed-order route rejects malformed orders before relay persistence", async () => {
  const response = await handleAppRequest({
    method: "POST",
    url: "/api/perps/v2/orders",
    host: "localhost",
    body: {order: {trader: "not-an-address"}, signature: "0x"}
  });
  assert.equal(response.status, 400);
  assert.match(String((response.body as {error?: unknown}).error ?? ""), /order\.trader must be a wallet address/);
});

test("Perps V2 cancellation reconciliation validates the wallet before RPC reads", async () => {
  const response = await handleAppRequest({
    method: "POST",
    url: "/api/perps/v2/orders/cancellation/reconcile",
    host: "localhost",
    body: {trader: "not-an-address", nonce: "1"}
  });
  assert.equal(response.status, 400);
  assert.match(String((response.body as {error?: unknown}).error ?? ""), /trader must be a wallet address/);
});
