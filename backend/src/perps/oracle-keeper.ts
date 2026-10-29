import {createPublicClient, createWalletClient, http, parseAbi, type Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {perpMarkets} from "./markets.js";

const ARC_TESTNET_CHAIN_ID = 5042002;

const oracleAbi = parseAbi([
  "function setPrice(bytes32 marketId,uint256 price) external",
  "function getPriceUnchecked(bytes32 marketId) view returns (uint256 price,uint256 lastUpdated)"
]);

const arcChain = {
  id: ARC_TESTNET_CHAIN_ID,
  name: "Arc Testnet",
  nativeCurrency: {name: "USDC", symbol: "USDC", decimals: 18},
  rpcUrls: {default: {http: [process.env.ARC_RPC_URL ?? "https://rpc.testnet.arc.io"]}}
} as const;

function requiredEnv(key: string) {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is required`);
  return value;
}

function keeperPrivateKey() {
  const raw = requiredEnv("PERP_ORACLE_KEEPER_PRIVATE_KEY");
  return raw.startsWith("0x") ? raw as Hex : `0x${raw}` as Hex;
}

async function fetchBinancePrice(symbol: string) {
  const response = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${symbol}`);
  if (!response.ok) throw new Error(`Binance price failed for ${symbol}: ${response.status}`);
  const data = await response.json() as {price?: string};
  const price = Number(data.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error(`Invalid Binance price for ${symbol}`);
  return BigInt(Math.round(price * 1e8));
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startPerpOracleKeeper() {
  const configuredChainId = Number(process.env.ARC_CHAIN_ID ?? ARC_TESTNET_CHAIN_ID);
  if (configuredChainId !== ARC_TESTNET_CHAIN_ID) {
    throw new Error(`Perps oracle keeper is locked to Arc Testnet (${ARC_TESTNET_CHAIN_ID}); received chain ${configuredChainId}`);
  }
  const oracle = requiredEnv("PERP_ORACLE_ADDRESS") as Hex;
  const account = privateKeyToAccount(keeperPrivateKey());
  const rpcUrl = process.env.ARC_RPC_URL ?? "https://rpc.testnet.arc.io";
  const publicClient = createPublicClient({chain: arcChain, transport: http(rpcUrl)});
  const walletClient = createWalletClient({account, chain: arcChain, transport: http(rpcUrl)});
  const connectedChainId = await publicClient.getChainId();
  if (connectedChainId !== ARC_TESTNET_CHAIN_ID) {
    throw new Error(`Perps oracle RPC is on chain ${connectedChainId}; expected Arc Testnet (${ARC_TESTNET_CHAIN_ID})`);
  }
  const oracleCode = await publicClient.getCode({address: oracle});
  if (!oracleCode || oracleCode === "0x") throw new Error("PERP_ORACLE_ADDRESS has no contract code on Arc Testnet");
  const intervalMs = Number(process.env.PERP_ORACLE_POLL_INTERVAL_MS ?? 20_000);

  console.log(`[perps] oracle keeper starting for ${oracle}`);
  console.log(`[perps] keeper wallet ${account.address}`);

  let backoffMs = 1_000;
  for (;;) {
    try {
      for (const market of perpMarkets) {
        const price = await fetchBinancePrice(market.binanceSymbol);
        const hash = await walletClient.writeContract({
          address: oracle,
          abi: oracleAbi,
          functionName: "setPrice",
          args: [market.id, price]
        });
        await publicClient.waitForTransactionReceipt({hash});
        console.log(`[perps] ${market.symbol} oracle updated at ${Number(price) / 1e8}`);
      }
      backoffMs = 1_000;
      await sleep(intervalMs);
    } catch (error) {
      console.error("[perps] oracle keeper loop failed", error);
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 60_000);
    }
  }
}

if (process.argv[1]?.endsWith("oracle-keeper.ts") || process.argv[1]?.endsWith("oracle-keeper.js")) {
  startPerpOracleKeeper().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
