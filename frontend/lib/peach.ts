import {ArcClient, ARC_TESTNET_CONFIG, type PreparedDirectSwap} from "@masterpeach/arc-aggregator-sdk";
import {createPublicClient, createWalletClient, custom, formatUnits, getAddress, http, parseUnits, type Address, type Hash} from "viem";
import {arcTestnet, arcTestnetWagmiChain} from "@/lib/arc";
import {xylonetSwapTokens, type SwapProgressStep, type XyloNetSwapToken} from "@/lib/contracts";
import {assertSuccessfulTransactionReceipt} from "@/lib/transaction-status";

/**
 * Peach's Arc Testnet router for V2 allowance swaps. Peach upgraded the testnet
 * router and confirmed this address (2026-12-30); SDK 1.4.1's default and
 * /router/status still name the previous one, 0x5FF5…0607, which no longer has
 * `executePlan`. The SDK checks every quote against this address, so a quote that
 * sends tokens anywhere else is refused. Drop the override once the SDK default
 * matches.
 */
export const PEACH_TESTNET_ROUTER = getAddress("0xfcf781866ae8933ade0b4bd056bb02525fd90663");

/** Peach quotes expire quickly; this is the window asked for, in seconds. */
const DEADLINE_SECS = 120;

export type PeachSwapQuote = {
  venue: "Peach";
  tokenIn: XyloNetSwapToken;
  tokenOut: XyloNetSwapToken;
  amountInRaw: bigint;
  amountOutRaw: bigint;
  amountIn: string;
  amountOut: string;
  /** Pools the route passes through. */
  hops: number;
  router: Address;
  executor: Address;
};

function peachPublicClient() {
  return createPublicClient({chain: arcTestnetWagmiChain, transport: http(arcTestnet.rpcUrl)});
}

function peachClient() {
  return new ArcClient(
    {...ARC_TESTNET_CONFIG, rpcUrl: arcTestnet.rpcUrl, executionRouterAddress: PEACH_TESTNET_ROUTER},
    peachPublicClient(),
    // SDK 1.4.1 calls a stored `fetch` detached from `window`, which browsers refuse
    // ("Illegal invocation"). Passing a wrapper keeps the call bound.
    {api: {fetch: (input, init) => globalThis.fetch(input, init)}}
  );
}

async function prepare(input: {tokenIn: XyloNetSwapToken; tokenOut: XyloNetSwapToken; amountInRaw: bigint; executor: Address; slippageBps: number}) {
  const prepared = await peachClient().swapAllowance({
    from: xylonetSwapTokens[input.tokenIn].address,
    target: xylonetSwapTokens[input.tokenOut].address,
    amount: input.amountInRaw,
    executor: input.executor,
    slippageBps: input.slippageBps,
    deadlineSecs: DEADLINE_SECS
  });
  // The SDK already enforces this; checked again because it decides where approvals go.
  if (getAddress(prepared.tx.to) !== PEACH_TESTNET_ROUTER || getAddress(prepared.approvalSpender) !== PEACH_TESTNET_ROUTER) {
    throw new Error("Peach returned a route for an unexpected router, so it was not used.");
  }
  return prepared;
}

function toQuote(input: {tokenIn: XyloNetSwapToken; tokenOut: XyloNetSwapToken; executor: Address}, prepared: PreparedDirectSwap): PeachSwapQuote {
  const tokenIn = xylonetSwapTokens[input.tokenIn];
  const tokenOut = xylonetSwapTokens[input.tokenOut];
  return {
    venue: "Peach",
    tokenIn: input.tokenIn,
    tokenOut: input.tokenOut,
    amountInRaw: prepared.amountIn,
    amountOutRaw: prepared.expectAmountOut,
    amountIn: formatUnits(prepared.amountIn, tokenIn.decimals),
    amountOut: formatUnits(prepared.expectAmountOut, tokenOut.decimals),
    hops: prepared.paths.length,
    router: PEACH_TESTNET_ROUTER,
    executor: input.executor
  };
}

/** A live Peach route for the connected wallet. Quotes are tied to the wallet that will swap. */
export async function quotePeachSwap(input: {tokenIn: XyloNetSwapToken; tokenOut: XyloNetSwapToken; amountIn: string; executor: Address; slippageBps: number}): Promise<PeachSwapQuote> {
  const amountInRaw = parseUnits(input.amountIn || "0", xylonetSwapTokens[input.tokenIn].decimals);
  if (amountInRaw <= 0n) throw new Error("Enter an amount greater than zero.");
  const prepared = await prepare({...input, amountInRaw});
  return toQuote(input, prepared);
}

/**
 * Approves the exact input amount if needed, then swaps from the person's own wallet.
 * Takes a fresh quote first, because the one on screen may have expired, and refuses
 * it if it pays out less than the shown quote allows for at the chosen slippage.
 */
export async function executePeachSwap(input: {
  quote: PeachSwapQuote;
  slippageBps: number;
  onStep?: (step: SwapProgressStep) => void;
}): Promise<{approveHash?: Hash; swapHash: Hash}> {
  if (!window.ethereum) throw new Error("No injected wallet found");
  const [rawAccount] = await window.ethereum.request<string[]>({method: "eth_requestAccounts"});
  if (!rawAccount) throw new Error("Wallet connection rejected");
  const account = getAddress(rawAccount);
  const chainId = Number.parseInt(await window.ethereum.request<string>({method: "eth_chainId"}), 16);
  if (chainId !== arcTestnet.id) throw new Error("Switch to Arc Testnet to swap through Peach.");
  if (account !== getAddress(input.quote.executor)) throw new Error("The connected wallet changed. Refresh the quote and try again.");

  const wallet = createWalletClient({account, chain: arcTestnetWagmiChain, transport: custom(window.ethereum)});
  const publicClient = peachPublicClient();
  const arc = peachClient();
  const floor = input.quote.amountOutRaw * BigInt(10_000 - input.slippageBps) / 10_000n;
  const fresh = async () => {
    const prepared = await prepare({...input.quote, amountInRaw: input.quote.amountInRaw, executor: account, slippageBps: input.slippageBps});
    if (prepared.expectAmountOut < floor) throw new Error("The Peach price moved beyond your slippage. Refresh the quote and try again.");
    return prepared;
  };

  let prepared = await fresh();
  let approveHash: Hash | undefined;
  const approval = await arc.buildDirectApprovalRequest(prepared, account);
  if (approval) {
    input.onStep?.("approving");
    approveHash = await wallet.sendTransaction({...approval.tx, account});
    assertSuccessfulTransactionReceipt(await publicClient.waitForTransactionReceipt({hash: approveHash}), "Peach token approval");
  }

  // Approving can outlast the quote; take a new one rather than send an expired plan.
  if (prepared.execution.plan.deadline <= BigInt(Math.floor(Date.now() / 1000) + 10)) prepared = await fresh();

  input.onStep?.("swapping");
  const tx = {to: prepared.tx.to, data: prepared.tx.data, value: prepared.tx.value, gas: prepared.tx.gas, account};
  await publicClient.call(tx);
  const swapHash = await wallet.sendTransaction(tx);
  return {approveHash, swapHash};
}
