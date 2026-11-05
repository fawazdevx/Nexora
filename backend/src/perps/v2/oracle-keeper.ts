import {pathToFileURL} from "node:url";
import {createPublicClient, createWalletClient, http, parseAbi, type Hex} from "viem";
import {keccak256, stringToHex} from "viem/utils";
import {privateKeyToAccount} from "viem/accounts";
import {config} from "../../config.js";
import {perpV2Markets} from "./markets.js";

const ARC_TESTNET_CHAIN_ID = 5042002;
const oracleAbi = parseAbi([
  "function setPrices(bytes32 marketId,uint128 markPrice,uint128 indexPrice,uint64 observedAt,bytes32 sourceSetHash) external",
  "function getPriceUnchecked(bytes32 marketId) view returns (uint128 price,uint64 observedAt)"
]);

const arcTestnet = {
  id: ARC_TESTNET_CHAIN_ID,
  name: "Arc Testnet",
  nativeCurrency: {name: "USDC", symbol: "USDC", decimals: 18},
  rpcUrls: {default: {http: [config.arc.rpcUrl]}}
} as const;

type OracleSource = {name: "binance" | "coinbase"; price: bigint; observedAt: number};

function parsePriceE8(raw: string) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) throw new Error("Price source returned a malformed decimal");
  const whole = BigInt(match[1]);
  const fractional = (match[2] ?? "").padEnd(9, "0");
  const firstEight = BigInt(fractional.slice(0, 8));
  const roundUp = Number(fractional[8] ?? "0") >= 5;
  const price = whole * 100_000_000n + firstEight + (roundUp ? 1n : 0n);
  if (price <= 0n || price > (1n << 128n) - 1n) throw new Error("Price source returned an out-of-range value");
  return price;
}

async function fetchBinance(symbol: string): Promise<OracleSource> {
  const response = await fetch(`https://api.binance.com/api/v3/aggTrades?symbol=${symbol}&limit=1`, {
    signal: AbortSignal.timeout(5_000),
    headers: {accept: "application/json"}
  });
  if (!response.ok) throw new Error(`Binance source unavailable (${response.status})`);
  const rows = await response.json() as Array<{p?: string; T?: number}>;
  const row = rows.at(-1);
  if (!row?.p || !Number.isSafeInteger(row.T)) throw new Error("Binance source response was incomplete");
  return {name: "binance", price: parsePriceE8(row.p), observedAt: Math.floor(Number(row.T) / 1000)};
}

async function fetchCoinbase(product: string): Promise<OracleSource> {
  const response = await fetch(`https://api.exchange.coinbase.com/products/${product}/ticker`, {
    signal: AbortSignal.timeout(5_000),
    headers: {accept: "application/json", "user-agent": "NexoraPerp-Testnet-Oracle/1.0"}
  });
  if (!response.ok) throw new Error(`Coinbase source unavailable (${response.status})`);
  const data = await response.json() as {price?: string; time?: string};
  const observedAt = data.time ? Math.floor(Date.parse(data.time) / 1000) : Number.NaN;
  if (!data.price || !Number.isSafeInteger(observedAt)) throw new Error("Coinbase source response was incomplete");
  return {name: "coinbase", price: parsePriceE8(data.price), observedAt};
}

/// Binance USD-M futures mark price — the perp reference that carries the funding premium over the spot index.
async function fetchFuturesMark(symbol: string): Promise<OracleSource> {
  const response = await fetch(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${symbol}`, {
    signal: AbortSignal.timeout(5_000),
    headers: {accept: "application/json"}
  });
  if (!response.ok) throw new Error(`Binance futures mark unavailable (${response.status})`);
  const data = await response.json() as {markPrice?: string; time?: number};
  if (!data.markPrice || !Number.isSafeInteger(data.time)) throw new Error("Binance futures mark response was incomplete");
  return {name: "binance", price: parsePriceE8(data.markPrice), observedAt: Math.floor(Number(data.time) / 1000)};
}

async function fetchMarkAndIndex(symbol: string, binanceSymbol: string, coinbaseProduct: string) {
  const [index, mark] = await Promise.all([
    fetchAggregate(symbol, binanceSymbol, coinbaseProduct),
    fetchFuturesMark(binanceSymbol)
  ]);
  const now = Math.floor(Date.now() / 1000);
  const maxAge = config.perpsV2.sourceMaxAgeSeconds;
  if (mark.observedAt > now + 1 || now - mark.observedAt > maxAge) {
    throw new Error(`${symbol} futures mark timestamp is stale`);
  }
  // Mark legitimately differs from the index by the funding premium, so no mark-vs-index disagreement cap here;
  // the onchain oracle still bounds each series' step-to-step deviation.
  const markObservedAt = BigInt(mark.observedAt);
  const observedAt = index.observedAt < markObservedAt ? index.observedAt : markObservedAt;
  const sourceSetHash = keccak256(stringToHex(JSON.stringify({
    symbol,
    markPrice: mark.price.toString(),
    markAt: mark.observedAt,
    indexPrice: index.price.toString()
  })));
  return {markPrice: mark.price, indexPrice: index.price, observedAt, sourceSetHash};
}

async function fetchAggregate(symbol: string, binanceSymbol: string, coinbaseProduct: string) {
  const [binance, coinbase] = await Promise.all([
    fetchBinance(binanceSymbol),
    fetchCoinbase(coinbaseProduct)
  ]);
  const now = Math.floor(Date.now() / 1000);
  const maxAge = config.perpsV2.sourceMaxAgeSeconds;
  if (
    binance.observedAt > now + 1 || coinbase.observedAt > now + 1
      || now - binance.observedAt > maxAge || now - coinbase.observedAt > maxAge
      || Math.abs(binance.observedAt - coinbase.observedAt) > maxAge
  ) throw new Error(`${symbol} source timestamps are stale or disagree on recency`);

  const average = (binance.price + coinbase.price) / 2n;
  const delta = binance.price > coinbase.price ? binance.price - coinbase.price : coinbase.price - binance.price;
  if (delta * 10_000n > average * BigInt(config.perpsV2.sourceMaxDisagreementBps)) {
    throw new Error(`${symbol} source prices disagree beyond the configured testnet threshold`);
  }

  // Use the older observation time so the onchain heartbeat reflects the oldest input.
  const observedAt = Math.min(binance.observedAt, coinbase.observedAt);
  const sourceSetHash = keccak256(stringToHex(
    JSON.stringify({symbol, binancePrice: binance.price.toString(), binanceAt: binance.observedAt,
      coinbasePrice: coinbase.price.toString(), coinbaseAt: coinbase.observedAt})
  ));
  return {price: average, observedAt: BigInt(observedAt), sourceSetHash};
}

function requiredAddress(value: string, name: string): Hex {
  if (!/^0x[\da-fA-F]{40}$/.test(value)) throw new Error(`${name} must be configured as an EVM address`);
  return value as Hex;
}

function keeperKey() {
  const value = config.perpsV2.oracleReporterPrivateKey;
  if (!/^0x[\da-fA-F]{64}$/.test(value)) throw new Error("PERP_V2_ORACLE_REPORTER_PRIVATE_KEY must be a 32-byte hex key");
  return value as Hex;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startPerpV2OracleKeeper() {
  if (config.arc.chainId !== ARC_TESTNET_CHAIN_ID) {
    throw new Error(`Perps V2 oracle keeper is testnet-only (expected chain ${ARC_TESTNET_CHAIN_ID})`);
  }
  const oracle = requiredAddress(config.perpsV2.oracle, "PERP_V2_ORACLE_ADDRESS");
  const account = privateKeyToAccount(keeperKey());
  if (account.address.toLowerCase() !== config.perpsV2.oracleReporterAddress.toLowerCase()) {
    throw new Error("Oracle reporter key does not derive to PERP_V2_ORACLE_REPORTER_ADDRESS");
  }

  const publicClient = createPublicClient({chain: arcTestnet, transport: http(config.arc.rpcUrl)});
  const walletClient = createWalletClient({account, chain: arcTestnet, transport: http(config.arc.rpcUrl)});
  const connectedChainId = await publicClient.getChainId();
  if (connectedChainId !== ARC_TESTNET_CHAIN_ID) {
    throw new Error(`Perps V2 keeper RPC resolved to chain ${connectedChainId}`);
  }
  const code = await publicClient.getCode({address: oracle});
  if (!code || code === "0x") throw new Error("PERP_V2_ORACLE_ADDRESS has no contract code on Arc Testnet");

  console.log(`[perps-v2] testnet oracle keeper ${account.address}; oracle ${oracle}`);
  let backoffMs = 1_000;
  for (;;) {
    try {
      for (const market of perpV2Markets) {
        try {
          const report = await fetchMarkAndIndex(market.symbol, market.binanceSymbol, market.coinbaseProduct);
          const hash = await walletClient.writeContract({
            address: oracle,
            abi: oracleAbi,
            functionName: "setPrices",
            args: [market.id, report.markPrice, report.indexPrice, report.observedAt, report.sourceSetHash]
          });
          const receipt = await publicClient.waitForTransactionReceipt({hash, confirmations: 1});
          if (receipt.status !== "success") throw new Error("Arc rejected the oracle report transaction");
          console.log(
            `[perps-v2] ${market.symbol} mark ${Number(report.markPrice) / 1e8} / index ${Number(report.indexPrice) / 1e8} USD at ${report.observedAt}`
          );
        } catch (error) {
          console.error(`[perps-v2] ${market.symbol} report skipped`, error);
        }
      }
      backoffMs = 1_000;
      await sleep(config.perpsV2.oraclePollIntervalMs);
    } catch (error) {
      console.error("[perps-v2] oracle keeper loop failed", error);
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 60_000);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startPerpV2OracleKeeper().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
