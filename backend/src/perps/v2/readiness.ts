import {createPublicClient, getAddress, http, type Address, type Hex} from "viem";
import {config} from "../../config.js";
import {perpV2Markets} from "./markets.js";

const ARC_TESTNET_USDC = "0x3600000000000000000000000000000000000000".toLowerCase();

const registryAbi = [
  {type: "function", name: "marketCount", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {type: "function", name: "marketAt", stateMutability: "view", inputs: [{name: "index", type: "uint256"}], outputs: [{type: "bytes32"}]},
  {type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "riskGuardian", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {
    type: "function", name: "getMarket", stateMutability: "view",
    inputs: [{name: "marketId", type: "bytes32"}],
    outputs: [{name: "config", type: "tuple", components: [
      {name: "listed", type: "bool"}, {name: "enabled", type: "bool"}, {name: "reduceOnly", type: "bool"},
      {name: "maxLeverageBps", type: "uint32"}, {name: "initialMarginBps", type: "uint16"},
      {name: "maintenanceMarginBps", type: "uint16"}, {name: "tradeFeeBps", type: "uint16"},
      {name: "liquidationPenaltyBps", type: "uint16"}, {name: "maxOrderAgeSeconds", type: "uint64"},
      {name: "oracleHeartbeatSeconds", type: "uint32"}, {name: "oracleDeviationBps", type: "uint16"},
      {name: "maxExecutionDeviationBps", type: "uint16"}, {name: "maxPositionNotionalUsdc", type: "uint128"},
      {name: "maxOpenInterestUsdc", type: "uint128"}, {name: "fundingIntervalSeconds", type: "uint64"},
      {name: "twapWindowSeconds", type: "uint64"}, {name: "fundingRateCapWad", type: "uint64"}
    ]}]
  }
] as const;

const oracleAbi = [
  {type: "function", name: "marketRegistry", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "reporter", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "getPriceUnchecked", stateMutability: "view", inputs: [{name: "marketId", type: "bytes32"}], outputs: [
    {name: "price", type: "uint128"}, {name: "observedAt", type: "uint64"}
  ]}
] as const;

const collateralAbi = [
  {type: "function", name: "usdc", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "clearinghouse", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "wiringLocked", stateMutability: "view", inputs: [], outputs: [{type: "bool"}]}
] as const;

const insuranceAbi = [
  {type: "function", name: "usdc", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "collateral", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "clearinghouse", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "wiringLocked", stateMutability: "view", inputs: [], outputs: [{type: "bool"}]},
  {type: "function", name: "reserveAccounting", stateMutability: "view", inputs: [], outputs: [
    {name: "actualReserve", type: "uint256"}, {name: "accountedReserve", type: "uint256"}, {name: "solvent", type: "bool"}
  ]}
] as const;

const clearinghouseAbi = [
  {type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "riskGuardian", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "settlement", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "marketRegistry", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "oracle", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "collateral", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "insuranceFund", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "policyRegistry", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "globalReduceOnly", stateMutability: "view", inputs: [], outputs: [{type: "bool"}]},
  {type: "function", name: "collateralAccounting", stateMutability: "view", inputs: [], outputs: [
    {name: "heldUsdc", type: "uint256"}, {name: "traderClaimsUsdc", type: "uint256"}, {name: "solvent", type: "bool"}
  ]},
  {type: "function", name: "marketAccounting", stateMutability: "view", inputs: [{name: "marketId", type: "bytes32"}], outputs: [
    {name: "longQuantity", type: "uint128"}, {name: "shortQuantity", type: "uint128"}, {name: "signedEntryValueRaw", type: "int256"}
  ]},
  {type: "function", name: "lastFundingRateWad", stateMutability: "view", inputs: [{name: "marketId", type: "bytes32"}], outputs: [{type: "int256"}]},
  {type: "function", name: "lastFundingTime", stateMutability: "view", inputs: [{name: "marketId", type: "bytes32"}], outputs: [{type: "uint64"}]}
] as const;

const settlementAbi = [
  {type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "marketRegistry", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "fillExecutor", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "liquidationEngine", stateMutability: "view", inputs: [], outputs: [{type: "address"}]}
] as const;

const liquidationAbi = [
  {type: "function", name: "settlement", stateMutability: "view", inputs: [], outputs: [{type: "address"}]}
] as const;

const erc20Abi = [
  {type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{type: "uint8"}]}
] as const;

type WiringSnapshot = {
  expected: {
    usdc: string;
    policyRegistry: string;
    marketRegistry: string;
    oracle: string;
    collateral: string;
    insuranceFund: string;
    clearinghouse: string;
    orderSettlement: string;
    liquidationEngine: string;
    oracleReporter: string;
  };
  observed: {
    tokenAddress: string;
    tokenDecimals: number;
    registryOwner: string;
    registryGuardian: string;
    oracleOwner: string;
    oracleRegistry: string;
    oracleReporter: string;
    collateralOwner: string;
    collateralUsdc: string;
    collateralClearinghouse: string;
    collateralWiringLocked: boolean;
    insuranceOwner: string;
    insuranceUsdc: string;
    insuranceCollateral: string;
    insuranceClearinghouse: string;
    insuranceWiringLocked: boolean;
    clearinghouseOwner: string;
    clearinghouseGuardian: string;
    clearinghouseRegistry: string;
    clearinghouseOracle: string;
    clearinghouseCollateral: string;
    clearinghouseInsuranceFund: string;
    clearinghousePolicyRegistry: string;
    clearinghouseSettlement: string;
    settlementOwner: string;
    settlementRegistry: string;
    settlementFillExecutor: string;
    settlementLiquidationEngine: string;
    liquidationSettlement: string;
  };
};

function addressOrEmpty(value: string): Address | null {
  return /^0x[\da-fA-F]{40}$/.test(value) ? getAddress(value) : null;
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Pure wiring validation so deployment assumptions are testable without RPC access. */
export function validatePerpV2Wiring({expected, observed}: WiringSnapshot): string[] {
  const issues: string[] = [];
  const requireMatch = (label: string, actual: string, target: string) => {
    if (!sameAddress(actual, target)) issues.push(`${label} does not match the configured address`);
  };

  requireMatch("Configured USDC", expected.usdc, ARC_TESTNET_USDC);
  requireMatch("USDC token", observed.tokenAddress, expected.usdc);
  if (observed.tokenDecimals !== 6) issues.push(`USDC decimals are ${observed.tokenDecimals}; expected 6`);

  requireMatch("Policy registry", observed.clearinghousePolicyRegistry, expected.policyRegistry);
  requireMatch("Oracle reporter", observed.oracleReporter, expected.oracleReporter);
  requireMatch("Oracle market registry", observed.oracleRegistry, expected.marketRegistry);

  requireMatch("Collateral USDC", observed.collateralUsdc, expected.usdc);
  requireMatch("Collateral clearinghouse", observed.collateralClearinghouse, expected.clearinghouse);
  if (!observed.collateralWiringLocked) issues.push("Collateral wiring is not locked");

  requireMatch("Insurance USDC", observed.insuranceUsdc, expected.usdc);
  requireMatch("Insurance collateral", observed.insuranceCollateral, expected.collateral);
  requireMatch("Insurance clearinghouse", observed.insuranceClearinghouse, expected.clearinghouse);
  if (!observed.insuranceWiringLocked) issues.push("Insurance-fund wiring is not locked");

  requireMatch("Clearinghouse market registry", observed.clearinghouseRegistry, expected.marketRegistry);
  requireMatch("Clearinghouse oracle", observed.clearinghouseOracle, expected.oracle);
  requireMatch("Clearinghouse collateral", observed.clearinghouseCollateral, expected.collateral);
  requireMatch("Clearinghouse insurance fund", observed.clearinghouseInsuranceFund, expected.insuranceFund);
  requireMatch("Clearinghouse settlement", observed.clearinghouseSettlement, expected.orderSettlement);

  requireMatch("Order-settlement market registry", observed.settlementRegistry, expected.marketRegistry);
  requireMatch("Order-settlement fill executor", observed.settlementFillExecutor, expected.clearinghouse);
  requireMatch("Order-settlement liquidation engine", observed.settlementLiquidationEngine, expected.liquidationEngine);
  requireMatch("Liquidation engine settlement", observed.liquidationSettlement, expected.orderSettlement);

  const owners = [
    observed.registryOwner,
    observed.oracleOwner,
    observed.collateralOwner,
    observed.insuranceOwner,
    observed.clearinghouseOwner,
    observed.settlementOwner
  ];
  if (owners.some((owner) => !sameAddress(owner, observed.registryOwner))) {
    issues.push("Contract owner roles are inconsistent across the deployment");
  }
  requireMatch("Clearinghouse risk guardian", observed.clearinghouseGuardian, observed.registryGuardian);
  if (
    sameAddress(observed.registryOwner, observed.registryGuardian)
    || sameAddress(observed.registryOwner, observed.oracleReporter)
    || sameAddress(observed.registryGuardian, observed.oracleReporter)
  ) {
    issues.push("Owner, risk guardian, and oracle reporter must use distinct addresses");
  }

  return issues;
}

function unconfigured(chainId: number, issues: string[]) {
  return {configured: false, chainId, blockNumber: undefined, globalReduceOnly: undefined, markets: [], issues};
}

export async function readPerpV2Readiness() {
  const expected = {
    usdc: addressOrEmpty(config.contracts.usdc),
    policyRegistry: addressOrEmpty(config.perpsV2.policyRegistry),
    marketRegistry: addressOrEmpty(config.perpsV2.marketRegistry),
    oracle: addressOrEmpty(config.perpsV2.oracle),
    collateral: addressOrEmpty(config.perpsV2.collateral),
    insuranceFund: addressOrEmpty(config.perpsV2.insuranceFund),
    clearinghouse: addressOrEmpty(config.perpsV2.clearinghouse),
    orderSettlement: addressOrEmpty(config.perpsV2.orderSettlement),
    liquidationEngine: addressOrEmpty(config.perpsV2.liquidationEngine),
    oracleReporter: addressOrEmpty(config.perpsV2.oracleReporterAddress)
  };
  const missing = Object.entries(expected).filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) return unconfigured(config.arc.chainId, [`Missing or invalid Perps V2 configuration: ${missing.join(", ")}`]);
  if (config.arc.chainId !== 5042002) return unconfigured(config.arc.chainId, ["Perps V2 is restricted to Arc Testnet (chain ID 5042002)"]);

  // All entries have passed the address check above.
  const addresses = expected as {[K in keyof typeof expected]: Address};
  const client = createPublicClient({transport: http(config.arc.rpcUrl)});
  const chainId = await client.getChainId();
  if (chainId !== 5042002) return unconfigured(chainId, [`Configured Arc RPC returned chain ID ${chainId}; expected 5042002`]);

  const contractAddresses = [
    addresses.usdc,
    addresses.policyRegistry,
    addresses.marketRegistry,
    addresses.oracle,
    addresses.collateral,
    addresses.insuranceFund,
    addresses.clearinghouse,
    addresses.orderSettlement,
    addresses.liquidationEngine
  ];
  const codeResults = await Promise.all(contractAddresses.map((address) => client.getCode({address})));
  const missingCode = contractAddresses.filter((_, index) => !codeResults[index] || codeResults[index] === "0x");
  if (missingCode.length > 0) {
    return unconfigured(chainId, [`No contract code at configured address(es): ${missingCode.join(", ")}`]);
  }

  const [tokenDecimals, registryOwner, registryGuardian, oracleOwner, oracleRegistry, oracleReporter,
    collateralUsdc, collateralOwner, collateralClearinghouse, collateralWiringLocked,
    insuranceUsdc, insuranceCollateral, insuranceOwner, insuranceClearinghouse, insuranceWiringLocked,
    clearinghouseOwner, clearinghouseGuardian, clearinghouseRegistry, clearinghouseOracle,
    clearinghouseCollateral, clearinghouseInsuranceFund, clearinghousePolicyRegistry, clearinghouseSettlement,
    settlementOwner, settlementRegistry, settlementFillExecutor, settlementLiquidationEngine,
    liquidationSettlement, globalReduceOnly, count] = await Promise.all([
    client.readContract({address: addresses.usdc, abi: erc20Abi, functionName: "decimals"}),
    client.readContract({address: addresses.marketRegistry, abi: registryAbi, functionName: "owner"}),
    client.readContract({address: addresses.marketRegistry, abi: registryAbi, functionName: "riskGuardian"}),
    client.readContract({address: addresses.oracle, abi: oracleAbi, functionName: "owner"}),
    client.readContract({address: addresses.oracle, abi: oracleAbi, functionName: "marketRegistry"}),
    client.readContract({address: addresses.oracle, abi: oracleAbi, functionName: "reporter"}),
    client.readContract({address: addresses.collateral, abi: collateralAbi, functionName: "usdc"}),
    client.readContract({address: addresses.collateral, abi: collateralAbi, functionName: "owner"}),
    client.readContract({address: addresses.collateral, abi: collateralAbi, functionName: "clearinghouse"}),
    client.readContract({address: addresses.collateral, abi: collateralAbi, functionName: "wiringLocked"}),
    client.readContract({address: addresses.insuranceFund, abi: insuranceAbi, functionName: "usdc"}),
    client.readContract({address: addresses.insuranceFund, abi: insuranceAbi, functionName: "collateral"}),
    client.readContract({address: addresses.insuranceFund, abi: insuranceAbi, functionName: "owner"}),
    client.readContract({address: addresses.insuranceFund, abi: insuranceAbi, functionName: "clearinghouse"}),
    client.readContract({address: addresses.insuranceFund, abi: insuranceAbi, functionName: "wiringLocked"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "owner"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "riskGuardian"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "marketRegistry"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "oracle"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "collateral"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "insuranceFund"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "policyRegistry"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "settlement"}),
    client.readContract({address: addresses.orderSettlement, abi: settlementAbi, functionName: "owner"}),
    client.readContract({address: addresses.orderSettlement, abi: settlementAbi, functionName: "marketRegistry"}),
    client.readContract({address: addresses.orderSettlement, abi: settlementAbi, functionName: "fillExecutor"}),
    client.readContract({address: addresses.orderSettlement, abi: settlementAbi, functionName: "liquidationEngine"}),
    client.readContract({address: addresses.liquidationEngine, abi: liquidationAbi, functionName: "settlement"}),
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "globalReduceOnly"}),
    client.readContract({address: addresses.marketRegistry, abi: registryAbi, functionName: "marketCount"})
  ]);

  const snapshot: WiringSnapshot = {
    expected: Object.fromEntries(Object.entries(addresses).map(([key, value]) => [key, value])) as WiringSnapshot["expected"],
    observed: {
      tokenAddress: addresses.usdc,
      tokenDecimals: Number(tokenDecimals),
      registryOwner, registryGuardian, oracleOwner, oracleRegistry, oracleReporter,
      collateralOwner, collateralUsdc, collateralClearinghouse, collateralWiringLocked,
      insuranceOwner, insuranceUsdc, insuranceCollateral, insuranceClearinghouse, insuranceWiringLocked,
      clearinghouseOwner, clearinghouseGuardian, clearinghouseRegistry, clearinghouseOracle,
      clearinghouseCollateral, clearinghouseInsuranceFund, clearinghousePolicyRegistry, clearinghouseSettlement,
      settlementOwner, settlementRegistry, settlementFillExecutor, settlementLiquidationEngine,
      liquidationSettlement
    }
  };
  const configurationIssues = validatePerpV2Wiring(snapshot);
  const accountingIssues: string[] = [];
  const [collateralAccounting, insuranceAccounting] = await Promise.all([
    client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "collateralAccounting"}),
    client.readContract({address: addresses.insuranceFund, abi: insuranceAbi, functionName: "reserveAccounting"})
  ]);
  const [collateralHeld, traderClaims, collateralSolvent] = collateralAccounting as readonly [bigint, bigint, boolean];
  const [insuranceActual, insuranceAccounted, insuranceSolvent] = insuranceAccounting as readonly [bigint, bigint, boolean];
  if (!collateralSolvent) accountingIssues.push("Collateral custody is below recorded trader claims; risk-increasing actions are disabled");
  if (!insuranceSolvent) accountingIssues.push("Insurance-fund assets are below its accounted reserve");
  if (count !== BigInt(perpV2Markets.length)) {
    configurationIssues.push(`Market registry contains ${count.toString()} markets; frontend expects ${perpV2Markets.length}`);
  }

  const block = await client.getBlock({blockTag: "latest"});
  const markets: Array<{
    id: Hex;
    symbol: string;
    listed: boolean;
    enabled: boolean;
    reduceOnly: boolean;
    maxLeverageBps: number;
    initialMarginBps: number;
    maintenanceMarginBps: number;
    tradeFeeBps: number;
    liquidationPenaltyBps: number;
    maxPositionNotionalUsdc: string;
    maxOpenInterestUsdc: string;
    oraclePriceE8: string;
    oracleObservedAt: string;
    oracleAgeSeconds: number | null;
    oracleFresh: boolean;
    longQuantity: string;
    shortQuantity: string;
    openInterestUsdc: string;
    fundingRateWad: string;
    fundingIntervalSeconds: number;
    lastFundingTime: string;
    nextFundingAt: number | null;
  }> = [];
  for (let index = 0n; index < count && index < 8n; index += 1n) {
    const marketId = await client.readContract({address: addresses.marketRegistry, abi: registryAbi, functionName: "marketAt", args: [index]}) as Hex;
    const [market, priceReport, accounting, fundingRate, fundingTime] = await Promise.all([
      client.readContract({address: addresses.marketRegistry, abi: registryAbi, functionName: "getMarket", args: [marketId]}),
      client.readContract({address: addresses.oracle, abi: oracleAbi, functionName: "getPriceUnchecked", args: [marketId]}),
      client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "marketAccounting", args: [marketId]}),
      client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "lastFundingRateWad", args: [marketId]}),
      client.readContract({address: addresses.clearinghouse, abi: clearinghouseAbi, functionName: "lastFundingTime", args: [marketId]})
    ]);
    const known = perpV2Markets.find((item) => item.id.toLowerCase() === marketId.toLowerCase());
    if (!known || !market.listed) configurationIssues.push(`Market registry contains an unexpected or unlisted market: ${marketId}`);
    const [price, observedAt] = priceReport as readonly [bigint, bigint];
    const [longQuantity, shortQuantity] = accounting as readonly [bigint, bigint, bigint];
    // Matches the contract's cap check: notionalUsdc(longQuantity, markPrice), rounded up. quantity 1e10 * price 1e8 / 1e12 -> USDC 1e6.
    const openInterestUsdc = price > 0n && longQuantity > 0n ? (longQuantity * price + 999_999_999_999n) / 1_000_000_000_000n : 0n;
    const fundingRateWad = fundingRate as bigint;
    const lastFundingTime = fundingTime as bigint;
    const fundingIntervalSeconds = Number(market.fundingIntervalSeconds);
    // The funding index has only been seeded once lastFundingTime > 0; the next poke is one interval later.
    const nextFundingAt = lastFundingTime > 0n ? Number(lastFundingTime) + fundingIntervalSeconds : null;
    const ageSeconds = observedAt > 0n && block.timestamp >= observedAt ? Number(block.timestamp - observedAt) : null;
    markets.push({
      id: marketId,
      symbol: known?.symbol ?? marketId,
      listed: market.listed,
      enabled: market.enabled,
      reduceOnly: market.reduceOnly,
      maxLeverageBps: Number(market.maxLeverageBps),
      initialMarginBps: Number(market.initialMarginBps),
      maintenanceMarginBps: Number(market.maintenanceMarginBps),
      tradeFeeBps: Number(market.tradeFeeBps),
      liquidationPenaltyBps: Number(market.liquidationPenaltyBps),
      maxPositionNotionalUsdc: market.maxPositionNotionalUsdc.toString(),
      maxOpenInterestUsdc: market.maxOpenInterestUsdc.toString(),
      oraclePriceE8: price.toString(),
      oracleObservedAt: observedAt.toString(),
      oracleAgeSeconds: ageSeconds,
      oracleFresh: ageSeconds !== null && ageSeconds <= Number(market.oracleHeartbeatSeconds),
      longQuantity: longQuantity.toString(),
      shortQuantity: shortQuantity.toString(),
      openInterestUsdc: openInterestUsdc.toString(),
      fundingRateWad: fundingRateWad.toString(),
      fundingIntervalSeconds,
      lastFundingTime: lastFundingTime.toString(),
      nextFundingAt
    });
  }

  const configuredMarketIds = new Set(markets.filter((market) => market.listed).map((market) => market.id.toLowerCase()));
  for (const expectedMarket of perpV2Markets) {
    if (!configuredMarketIds.has(expectedMarket.id.toLowerCase())) configurationIssues.push(`Required market is not listed: ${expectedMarket.symbol}`);
  }

  return {
    configured: configurationIssues.length === 0,
    chainId,
    blockNumber: block.number.toString(),
    globalReduceOnly: Boolean(globalReduceOnly),
    markets,
    accounting: {
      collateralHeldUsdc: collateralHeld.toString(),
      traderClaimsUsdc: traderClaims.toString(),
      collateralSolvent,
      insuranceActualReserveUsdc: insuranceActual.toString(),
      insuranceAccountedReserveUsdc: insuranceAccounted.toString(),
      insuranceSolvent
    },
    issues: [...configurationIssues, ...accountingIssues]
  };
}
