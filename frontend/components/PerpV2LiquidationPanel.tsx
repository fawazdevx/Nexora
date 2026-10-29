import {useEffect, useRef, useState} from "react";
import {AlertTriangle, Loader2, ShieldAlert} from "lucide-react";
import toast from "react-hot-toast";
import {formatUnits, isAddress, zeroAddress, type Address, type Hex} from "viem";
import {useAccount, usePublicClient, useReadContract, useSignTypedData, useWriteContract} from "wagmi";
import {arcTestnet} from "@/lib/arc";
import {userFacingPaymentError} from "@/lib/user-errors";
import {
  PERP_V2_ADDRESSES,
  PERP_V2_CLEARINGHOUSE_ABI,
  PERP_V2_CONFIGURED,
  PERP_V2_LIQUIDATION_ABI,
  PERP_V2_ORDER_TYPES,
  parsePerpPrice,
  type PerpV2Order
} from "@/lib/perps-v2";

type Props = {
  marketId: Hex;
  marketBase: string;
  oraclePriceE8: bigint;
  oracleFresh: boolean;
  marketAcceptsRisk: boolean;
  initialMarginBps: number;
  maxPositionNotionalUsdc: string;
  tradeFeeBps: number;
  liquidationPenaltyBps: number;
  onSettled(): Promise<void>;
};

export function PerpV2LiquidationPanel(props: Props) {
  const {address, isConnected} = useAccount();
  const publicClient = usePublicClient({chainId: arcTestnet.id});
  const {writeContractAsync} = useWriteContract();
  const {signTypedDataAsync} = useSignTypedData();
  const [targetText, setTargetText] = useState("");
  const [executionPriceText, setExecutionPriceText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const initializedMarket = useRef<Hex>(props.marketId);
  const target = isAddress(targetText) ? targetText as Address : zeroAddress;
  const enabled = PERP_V2_CONFIGURED && isConnected && target !== zeroAddress;

  const positionRead = useReadContract({
    address: PERP_V2_ADDRESSES.clearinghouse,
    abi: PERP_V2_CLEARINGHOUSE_ABI,
    functionName: "positions",
    args: [target, props.marketId],
    chainId: arcTestnet.id,
    query: {enabled, refetchInterval: 8_000}
  });
  const equityRead = useReadContract({
    address: PERP_V2_ADDRESSES.clearinghouse,
    abi: PERP_V2_CLEARINGHOUSE_ABI,
    functionName: "accountEquity",
    args: [target, props.marketId],
    chainId: arcTestnet.id,
    query: {enabled, refetchInterval: 8_000}
  });
  const maintenanceRead = useReadContract({
    address: PERP_V2_ADDRESSES.clearinghouse,
    abi: PERP_V2_CLEARINGHOUSE_ABI,
    functionName: "maintenanceRequirement",
    args: [target, props.marketId],
    chainId: arcTestnet.id,
    query: {enabled, refetchInterval: 8_000}
  });
  const nonceRead = useReadContract({
    address: PERP_V2_ADDRESSES.orderSettlement,
    abi: [{type: "function", name: "minValidNonce", stateMutability: "view", inputs: [{name: "trader", type: "address"}], outputs: [{type: "uint64"}]}] as const,
    functionName: "minValidNonce",
    args: [address ?? zeroAddress],
    chainId: arcTestnet.id,
    query: {enabled: Boolean(isConnected && address && props.marketAcceptsRisk)}
  });
  const liquidatorCollateralRead = useReadContract({
    address: PERP_V2_ADDRESSES.clearinghouse,
    abi: PERP_V2_CLEARINGHOUSE_ABI,
    functionName: "freeCollateral",
    args: [address ?? zeroAddress],
    chainId: arcTestnet.id,
    query: {enabled: Boolean(isConnected && address), refetchInterval: 8_000}
  });

  const position = positionRead.data as readonly [bigint, bigint, bigint] | undefined;
  const quantity = position?.[0] ?? 0n;
  const margin = position?.[1] ?? 0n;
  const equity = bigIntValue(equityRead.data);
  const maintenance = bigIntValue(maintenanceRead.data);
  const freeCollateral = bigIntValue(liquidatorCollateralRead.data);
  const displayPrice = Number(props.oraclePriceE8) / 1e8;
  useEffect(() => {
    if (initializedMarket.current !== props.marketId) {
      initializedMarket.current = props.marketId;
      setExecutionPriceText(displayPrice > 0 ? displayPrice.toFixed(2) : "");
      return;
    }
    setExecutionPriceText((current) => current || (displayPrice > 0 ? displayPrice.toFixed(2) : ""));
  }, [props.marketId, displayPrice]);
  const markNotional = (abs(quantity) * props.oraclePriceE8 + 999_999_999_999n) / 1_000_000_000_000n;
  const maxCloseFee = ceilDiv(markNotional * BigInt(props.tradeFeeBps), 10_000n);
  const liquidatable = quantity !== 0n && props.oracleFresh && equity <= maintenance + maxCloseFee;
  const executionPrice = parsePerpPrice(executionPriceText);
  const targetIsLong = quantity > 0n;
  const liquidatorIsBuy = targetIsLong;
  const targetSize = abs(quantity);
  const estimatedNotional = executionPrice > 0n
    ? (targetSize * executionPrice + 999_999_999_999n) / 1_000_000_000_000n
    : 0n;
  const initialMargin = ceilDiv(estimatedNotional * BigInt(props.initialMarginBps), 10_000n);
  const canSubmit = Boolean(
    isConnected && address && props.marketAcceptsRisk && props.oracleFresh && liquidatable
      && target !== zeroAddress && target !== address && executionPrice > 0n
      && estimatedNotional <= BigInt(props.maxPositionNotionalUsdc)
      && freeCollateral >= initialMargin + ceilDiv(estimatedNotional * BigInt(props.tradeFeeBps), 10_000n)
      && !busy
  );

  async function liquidate() {
    if (!address || !publicClient) return;
    if (!canSubmit) {
      setMessage("The target is not currently eligible, or the market, oracle, price bounds, or liquidator collateral check is not satisfied.");
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const block = await publicClient.getBlock({blockTag: "latest"});
      const storageKey = `nexora:perps-v2:nonce:${address.toLowerCase()}`;
      const storedNonce = BigInt(window.localStorage.getItem(storageKey) ?? "0");
      const minimumNonce = bigIntValue(nonceRead.data);
      const clockNonce = BigInt(Date.now()) * 4096n + BigInt(window.crypto.getRandomValues(new Uint16Array(1))[0]! & 4095);
      const nonce = [clockNonce, storedNonce + 1n, minimumNonce].reduce((max, value) => value > max ? value : max, 0n);
      window.localStorage.setItem(storageKey, nonce.toString());

      const order: PerpV2Order = {
        trader: address,
        marketId: props.marketId,
        isBuy: liquidatorIsBuy,
        quantity: targetSize,
        limitPrice: executionPrice,
        nonce,
        expiry: block.timestamp + 60n * 60n,
        maxFeeBps: props.tradeFeeBps,
        reduceOnly: false
      };
      const signature = await signTypedDataAsync({
        domain: {name: "NexoraPerp", version: "2", chainId: arcTestnet.id, verifyingContract: PERP_V2_ADDRESSES.orderSettlement},
        types: PERP_V2_ORDER_TYPES,
        primaryType: "Order",
        message: order
      });
      const args = [target, order, signature, targetSize, executionPrice] as const;
      await publicClient.simulateContract({
        account: address,
        address: PERP_V2_ADDRESSES.liquidationEngine,
        abi: PERP_V2_LIQUIDATION_ABI,
        functionName: "liquidate",
        args
      });
      const txHash = await writeContractAsync({
        address: PERP_V2_ADDRESSES.liquidationEngine,
        abi: PERP_V2_LIQUIDATION_ABI,
        functionName: "liquidate",
        args,
        chainId: arcTestnet.id
      });
      toast.loading("Liquidation submitted", {id: txHash});
      const receipt = await publicClient.waitForTransactionReceipt({hash: txHash});
      if (receipt.status !== "success") throw new Error("Liquidation transaction reverted.");
      toast.success("Liquidation confirmed on Arc Testnet", {id: txHash});
      setMessage(`Liquidation confirmed: ${txHash.slice(0, 10)}…${txHash.slice(-8)}.`);
      setTargetText("");
      await Promise.all([positionRead.refetch(), equityRead.refetch(), maintenanceRead.refetch(), liquidatorCollateralRead.refetch(), props.onSettled()]);
    } catch (error) {
      const friendly = userFacingPaymentError(error, "The liquidation could not be completed. No state changed unless the Arc transaction confirmed.");
      setMessage(friendly);
      toast.error(friendly);
    } finally {
      setBusy(false);
    }
  }

  const liquidationReward = ceilDiv(estimatedNotional * BigInt(props.liquidationPenaltyBps), 20_000n);

  return (
    <section className="rounded-2xl border border-amber-200/15 bg-[#0d0d16]/90 p-4 sm:p-5">
      <div className="flex items-start gap-2.5"><div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-amber-200/15 bg-amber-200/[0.06] text-amber-100"><ShieldAlert size={15} /></div><div><p className="font-semibold text-white">Liquidation monitor</p><p className="mt-1 text-[11px] leading-5 text-slate-500">Permissionless testnet action. The liquidator signs and funds the counter-position; the protocol never fabricates a backstop.</p></div></div>
      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_190px]">
        <label className="block"><span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Target wallet</span><input value={targetText} onChange={(event) => setTargetText(event.target.value)} spellCheck={false} placeholder="0x…" className="field mt-1.5 min-h-10 w-full px-3 py-2 font-mono text-xs" /></label>
      <label className="block"><span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Execution limit</span><input value={executionPriceText} onChange={(event) => setExecutionPriceText(event.target.value)} inputMode="decimal" placeholder={displayPrice > 0 ? displayPrice.toFixed(2) : "Oracle unavailable"} className="field mt-1.5 min-h-10 w-full px-3 py-2 font-mono text-xs" /></label>
      </div>
      {target !== zeroAddress && <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Target position" value={quantity === 0n ? "None" : `${quantity > 0n ? "Long" : "Short"} ${formatBase(targetSize)} ${props.marketBase}`} />
        <Stat label="Equity" value={`${formatUsdcSigned(equity)} USDC`} />
        <Stat label="Maintenance" value={`${formatUsdc(maintenance)} USDC`} />
        <Stat label="Penalty reward cap" value={`${formatUsdc(liquidationReward)} USDC max`} />
      </div>}
      {target !== zeroAddress && <p className={`mt-3 rounded-lg px-3 py-2 text-[10px] leading-4 ${liquidatable ? "border border-rose-300/15 bg-rose-300/[0.05] text-rose-100" : "border border-white/[0.07] bg-white/[0.02] text-slate-500"}`}>
        {quantity === 0n ? "No position exists for this wallet in the selected market." : !props.oracleFresh ? "Oracle is stale; liquidation is disabled." : liquidatable ? `Position is at or below maintenance including estimated close fee. Full close only; estimated liquidator margin is ${formatUsdc(initialMargin)} USDC plus fee.` : "Position is currently above the liquidation threshold."}
      </p>}
      <button type="button" disabled={!canSubmit} onClick={() => void liquidate()} className="mt-3 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-amber-200/20 bg-amber-200/[0.06] px-3 py-2 text-xs font-semibold text-amber-100 transition hover:border-amber-200/40 hover:bg-amber-200/[0.1] disabled:cursor-not-allowed disabled:opacity-40">
        {busy ? <Loader2 size={14} className="animate-spin" /> : <AlertTriangle size={14} />}{busy ? "Simulating and submitting…" : "Sign and submit full close"}
      </button>
      {message && <p className="mt-2 break-all text-[10px] leading-4 text-slate-400">{message}</p>}
    </section>
  );
}

function Stat({label, value}: {label: string; value: string}) {
  return <div className="min-w-0 rounded-lg border border-white/[0.06] bg-white/[0.025] p-2"><p className="text-[9px] uppercase tracking-wider text-slate-500">{label}</p><p className="mt-1 truncate font-mono text-[10px] tabular-nums text-slate-200">{value}</p></div>;
}

function bigIntValue(value: unknown) {
  return typeof value === "bigint" ? value : 0n;
}

function ceilDiv(numerator: bigint, denominator: bigint) {
  return numerator === 0n ? 0n : (numerator + denominator - 1n) / denominator;
}

function abs(value: bigint) {
  return value < 0n ? -value : value;
}

function formatUsdc(value: bigint) {
  return Number(formatUnits(value, 6)).toLocaleString("en-US", {maximumFractionDigits: 4});
}

function formatUsdcSigned(value: bigint) {
  return `${value > 0n ? "+" : ""}${formatUsdc(value)}`;
}

function formatBase(value: bigint) {
  return Number(formatUnits(value, 10)).toLocaleString("en-US", {maximumFractionDigits: 8});
}
