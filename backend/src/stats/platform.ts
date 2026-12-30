import type {StoreShape} from "../store.js";
import {isVisibleService} from "../store.js";

/**
 * Public, platform-wide figures for /stats. Totals and daily counts only: nothing
 * here may identify an operator, agent, builder or wallet.
 */

/** Arc Testnet routers the Swap page sends swaps to (frontend lib/contracts.ts and lib/peach.ts). */
export const SWAP_ROUTERS: Record<string, "XyloNet" | "Synthra" | "Peach"> = {
  "0x73742278c31a76dbb0d2587d03ef92e6e2141023": "XyloNet",
  "0xbf4479c07dc6fdc6daa764a0cca06969e894275f": "Synthra",
  "0xfcf781866ae8933ade0b4bd056bb02525fd90663": "Peach"
};

const ARC_USDC = "0x3600000000000000000000000000000000000000";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DAYS = 30;

export type SwapRecord = {
  id: string;
  txHash: string;
  venue: "XyloNet" | "Synthra" | "Peach";
  /** The USDC side of the swap, in or out. 0 when neither token was USDC. */
  volumeUsdc: number;
  swappedAt: string;
  recordedAt: string;
};

/** What the chain says about a transaction, enough to verify a swap. */
export type SwapTransaction = {
  status: "success" | "reverted";
  from: string;
  to: string | null;
  blockTimestamp: number;
  logs: Array<{address: string; topics: readonly `0x${string}`[]; data: `0x${string}`}>;
};

function round(value: number) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function dayKey(iso: string | number) {
  return new Date(iso).toISOString().slice(0, 10);
}

function topicAddress(topic?: string) {
  return topic && topic.length === 66 ? `0x${topic.slice(26)}`.toLowerCase() : "";
}

/**
 * Counts a swap made from the Swap page, once it is verified onchain: it succeeded,
 * it went to one of Nexora's swap routes, and the wallet reporting it sent it.
 * Reporting the same transaction again changes nothing.
 */
export async function recordSwap(
  store: StoreShape,
  input: {txHash: string; wallet: string},
  fetchTransaction: (txHash: `0x${string}`) => Promise<SwapTransaction>,
  now = Date.now()
): Promise<{recorded: boolean; venue: SwapRecord["venue"]; volumeUsdc: number}> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(input.txHash)) throw new Error("txHash must be a 32-byte transaction hash");
  const txHash = input.txHash.toLowerCase() as `0x${string}`;
  const existing = store.swapRecords.find((record) => record.txHash === txHash);
  if (existing) return {recorded: false, venue: existing.venue, volumeUsdc: existing.volumeUsdc};

  const tx = await fetchTransaction(txHash);
  if (tx.status !== "success") throw new Error("swap transaction did not succeed");
  const venue = SWAP_ROUTERS[(tx.to ?? "").toLowerCase()];
  if (!venue) throw new Error("transaction is not a Nexora swap route");
  const wallet = input.wallet.toLowerCase();
  if (tx.from.toLowerCase() !== wallet) throw new Error("swap was sent by another wallet");

  let usdcIn = 0n;
  let usdcOut = 0n;
  for (const log of tx.logs) {
    if (log.address.toLowerCase() !== ARC_USDC || log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
    const value = BigInt(log.data);
    if (topicAddress(log.topics[1]) === wallet) usdcIn += value;
    if (topicAddress(log.topics[2]) === wallet) usdcOut += value;
  }
  const volumeUsdc = round(Number(usdcIn > usdcOut ? usdcIn : usdcOut) / 1e6);

  // Re-check after the await: two reports of one swap may arrive together.
  if (store.swapRecords.some((record) => record.txHash === txHash)) return {recorded: false, venue, volumeUsdc};
  store.swapRecords.push({
    id: `swap_${txHash.slice(2, 18)}`,
    txHash,
    venue,
    volumeUsdc,
    swappedAt: new Date(tx.blockTimestamp * 1000).toISOString(),
    recordedAt: new Date(now).toISOString()
  });
  return {recorded: true, venue, volumeUsdc};
}

type Settlement = {usdc: number; at: string; source: "nexora" | "onchain" | "facilitator"};

/**
 * Every settled payment since launch, from three records that overlap: Nexora's own
 * payment records (complete, SDK settlements included), the indexed onchain ledger
 * (catches settlements Nexora's records miss) and the hosted facilitator (only its
 * most recent events are kept). Matched by transaction and request hash, so a
 * payment that appears in more than one is counted once.
 */
function settlementsSinceLaunch(store: StoreShape): Settlement[] {
  const seen = new Set<string>();
  const key = (value?: string | number | boolean | null) => (typeof value === "string" && value ? value.toLowerCase() : "");
  const isNew = (...keys: string[]) => {
    const present = keys.filter(Boolean);
    if (present.some((item) => seen.has(item))) return false;
    present.forEach((item) => seen.add(item));
    return true;
  };
  const out: Settlement[] = [];
  for (const payment of store.payments) {
    if (payment.status !== "settled") continue;
    isNew(key(payment.txHash), key(payment.requestHash));
    out.push({usdc: payment.grossAmountUsdc ?? payment.amountUsdc, at: payment.settledAt ?? payment.createdAt, source: "nexora"});
  }
  for (const event of store.indexedEvents) {
    if (event.contract !== "x402Ledger" || (event.event !== "RequestSettled" && event.event !== "AgentRequestSettled")) continue;
    if (!isNew(key(event.transactionHash), key(event.args.requestHash))) continue;
    out.push({usdc: event.amountUsdc ?? 0, at: event.blockTimestamp ? new Date(event.blockTimestamp * 1000).toISOString() : event.createdAt, source: "onchain"});
  }
  for (const event of store.facilitatorEvents) {
    if (event.kind !== "settle" || event.status !== "success") continue;
    if (!isNew(key(event.txHash), key(event.requestHash))) continue;
    out.push({usdc: event.amountUsdc ?? 0, at: event.createdAt, source: "facilitator"});
  }
  return out;
}

export function platformStats(store: StoreShape, now = Date.now()) {
  const managed = store.agents.filter((agent) => agent.walletKind !== "external_eoa");
  const settlements = settlementsSinceLaunch(store);
  const liveServices = store.services.filter(isVisibleService);
  const vault = store.indexedEvents.filter((event) => event.contract === "saveEarnVault");
  const released = store.escrows.filter((escrow) => escrow.status === "released");
  const sum = (values: number[]) => round(values.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0));
  const bySource = (source: Settlement["source"]) => sum(settlements.filter((item) => item.source === source).map((item) => item.usdc));

  // Agent wallets Nexora created (one per chain), plus agents registered onchain that
  // Nexora's records don't hold, such as ones created before a data reset.
  const knownWallets = new Set<string>();
  for (const agent of managed) {
    if (agent.address) knownWallets.add(agent.address.toLowerCase());
    for (const wallet of agent.chainWallets ?? []) if (wallet.address) knownWallets.add(wallet.address.toLowerCase());
  }
  const operators = new Set(managed.map((agent) => agent.operatorAddress.toLowerCase()));
  const onchainOnly = new Set<string>();
  for (const event of store.indexedEvents) {
    if (event.contract !== "policyRegistry" || event.event !== "AgentRegistered") continue;
    const wallet = typeof event.args.agentWallet === "string" ? event.args.agentWallet.toLowerCase() : "";
    if (typeof event.args.operator === "string") operators.add(event.args.operator.toLowerCase());
    if (wallet && !knownWallets.has(wallet)) onchainOnly.add(wallet);
  }
  const agentsByDay = managed.map((agent) => agent.createdAt);

  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const daily = Array.from({length: DAYS}, (_, index) => ({
    date: dayKey(today.getTime() - (DAYS - 1 - index) * 86_400_000),
    agentsCreated: 0,
    paymentVolumeUsdc: 0,
    payments: 0,
    swapVolumeUsdc: 0
  }));
  const byDate = new Map(daily.map((point) => [point.date, point]));
  for (const createdAt of agentsByDay) {
    const point = byDate.get(dayKey(createdAt));
    if (point) point.agentsCreated += 1;
  }
  for (const settlement of settlements) {
    const point = byDate.get(dayKey(settlement.at));
    if (point) {
      point.payments += 1;
      point.paymentVolumeUsdc = round(point.paymentVolumeUsdc + settlement.usdc);
    }
  }
  for (const swap of store.swapRecords) {
    const point = byDate.get(dayKey(swap.swappedAt));
    if (point) point.swapVolumeUsdc = round(point.swapVolumeUsdc + swap.volumeUsdc);
  }

  return {
    updatedAt: new Date(now).toISOString(),
    agents: {
      created: managed.length + onchainOnly.size,
      active: managed.filter((agent) => !agent.archivedAt && agent.policy.active !== false && agent.address).length,
      wallets: knownWallets.size,
      operators: operators.size,
      externalWallets: store.agents.length - managed.length
    },
    payments: {
      settledCount: settlements.length,
      volumeUsdc: sum(settlements.map((item) => item.usdc)),
      bySource: {nexoraUsdc: bySource("nexora"), onchainOnlyUsdc: bySource("onchain"), facilitatorUsdc: bySource("facilitator")},
      blockedCount: store.payments.filter((payment) => payment.status === "policy_blocked").length
    },
    escrow: {
      releasedCount: released.length,
      releasedUsdc: sum(released.map((escrow) => escrow.amountUsdc))
    },
    swaps: {
      count: store.swapRecords.length,
      volumeUsdc: sum(store.swapRecords.map((swap) => swap.volumeUsdc))
    },
    earn: {
      depositVolumeUsdc: sum(vault.filter((event) => event.event === "Deposited").map((event) => event.amountUsdc ?? 0)),
      withdrawalVolumeUsdc: sum(vault.filter((event) => event.event === "Withdrawn").map((event) => event.amountUsdc ?? 0))
    },
    services: {
      live: liveServices.length,
      builders: new Set(liveServices.map((service) => service.publisherAddress.toLowerCase())).size,
      earningBuilders: new Set(store.payments.filter((payment) => payment.status === "settled").map((payment) => payment.publisherAddress.toLowerCase())).size
    },
    daily
  };
}
