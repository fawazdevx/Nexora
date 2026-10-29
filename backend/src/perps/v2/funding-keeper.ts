import {pathToFileURL} from "node:url";
import {createPublicClient, createWalletClient, http, parseAbi, type Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {config} from "../../config.js";
import {perpV2Markets} from "./markets.js";

const ARC_TESTNET_CHAIN_ID = 5042002;
const clearinghouseAbi = parseAbi([
  "function pokeFunding(bytes32 marketId) external",
  "function lastFundingTime(bytes32 marketId) view returns (uint64)",
  "function cumulativeFundingIndex(bytes32 marketId) view returns (int256)",
  "function lastFundingRateWad(bytes32 marketId) view returns (int256)"
]);

const arcTestnet = {
  id: ARC_TESTNET_CHAIN_ID,
  name: "Arc Testnet",
  nativeCurrency: {name: "USDC", symbol: "USDC", decimals: 18},
  rpcUrls: {default: {http: [config.arc.rpcUrl]}}
} as const;

function requiredAddress(value: string, name: string): Hex {
  if (!/^0x[\da-fA-F]{40}$/.test(value)) throw new Error(`${name} must be configured as an EVM address`);
  return value as Hex;
}

function keeperKey() {
  const value = config.perpsV2.fundingKeeperPrivateKey;
  if (!/^0x[\da-fA-F]{64}$/.test(value)) {
    throw new Error("PERP_V2_FUNDING_KEEPER_PRIVATE_KEY (or the oracle reporter key) must be a 32-byte hex key");
  }
  return value as Hex;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/// Advances each market's cumulative funding index once per funding interval. pokeFunding is permissionless
/// and reverts between intervals / on a stale oracle, so those are simulated away rather than sent.
export async function startPerpV2FundingKeeper() {
  if (config.arc.chainId !== ARC_TESTNET_CHAIN_ID) {
    throw new Error(`Perps V2 funding keeper is testnet-only (expected chain ${ARC_TESTNET_CHAIN_ID})`);
  }
  const clearinghouse = requiredAddress(config.perpsV2.clearinghouse, "PERP_V2_CLEARINGHOUSE_ADDRESS");
  const account = privateKeyToAccount(keeperKey());
  if (account.address.toLowerCase() !== config.perpsV2.fundingKeeperAddress.toLowerCase()) {
    throw new Error("Funding keeper key does not derive to PERP_V2_FUNDING_KEEPER_ADDRESS");
  }

  const publicClient = createPublicClient({chain: arcTestnet, transport: http(config.arc.rpcUrl)});
  const walletClient = createWalletClient({account, chain: arcTestnet, transport: http(config.arc.rpcUrl)});
  const connectedChainId = await publicClient.getChainId();
  if (connectedChainId !== ARC_TESTNET_CHAIN_ID) {
    throw new Error(`Perps V2 funding keeper RPC resolved to chain ${connectedChainId}`);
  }
  const code = await publicClient.getCode({address: clearinghouse});
  if (!code || code === "0x") throw new Error("PERP_V2_CLEARINGHOUSE_ADDRESS has no contract code on Arc Testnet");

  console.log(`[perps-v2] testnet funding keeper ${account.address}; clearinghouse ${clearinghouse}`);
  let backoffMs = 1_000;
  for (;;) {
    try {
      for (const market of perpV2Markets) {
        try {
          const [lastPokeBefore, indexBefore] = await Promise.all([
            publicClient.readContract({
              address: clearinghouse,
              abi: clearinghouseAbi,
              functionName: "lastFundingTime",
              args: [market.id]
            }),
            publicClient.readContract({
              address: clearinghouse,
              abi: clearinghouseAbi,
              functionName: "cumulativeFundingIndex",
              args: [market.id]
            })
          ]);
          // Simulate first: an interval-not-elapsed or stale-oracle revert is expected and must not spend gas.
          await publicClient.simulateContract({
            account,
            address: clearinghouse,
            abi: clearinghouseAbi,
            functionName: "pokeFunding",
            args: [market.id]
          });
          const hash = await walletClient.writeContract({
            address: clearinghouse,
            abi: clearinghouseAbi,
            functionName: "pokeFunding",
            args: [market.id]
          });
          const receipt = await publicClient.waitForTransactionReceipt({hash, confirmations: 1});
          if (receipt.status !== "success") throw new Error("Arc rejected the funding poke transaction");
          const [indexAfter, rateAfter] = await Promise.all([
            publicClient.readContract({
              address: clearinghouse,
              abi: clearinghouseAbi,
              functionName: "cumulativeFundingIndex",
              args: [market.id]
            }),
            publicClient.readContract({
              address: clearinghouse,
              abi: clearinghouseAbi,
              functionName: "lastFundingRateWad",
              args: [market.id]
            })
          ]);
          if (lastPokeBefore === 0n) {
            console.log(`[perps-v2] ${market.symbol} funding window initialized; no rate accrued`);
          } else if (indexAfter !== indexBefore) {
            console.log(`[perps-v2] ${market.symbol} funding index updated; rate ${rateAfter.toString()} WAD`);
          } else {
            console.log(`[perps-v2] ${market.symbol} funding interval processed; index unchanged`);
          }
        } catch (error) {
          // Between intervals this is normal (FundingIntervalNotElapsed / stale oracle); keep it quiet.
          console.log(`[perps-v2] ${market.symbol} funding poke skipped: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
        }
      }
      backoffMs = 1_000;
      await sleep(config.perpsV2.fundingPollIntervalMs);
    } catch (error) {
      console.error("[perps-v2] funding keeper loop failed", error);
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 60_000);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startPerpV2FundingKeeper().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
