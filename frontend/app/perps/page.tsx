import {useCallback, useEffect, useMemo, useState} from "react";
import {Activity, AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Check, ChevronDown, Clock3, ExternalLink, Info, Loader2, RefreshCw, ShieldAlert, ShieldCheck, TrendingDown, TrendingUp, X} from "lucide-react";
import {motion} from "framer-motion";
import toast from "react-hot-toast";
import {formatUnits, parseUnits, zeroAddress, type Address, type Hex} from "viem";
import {useAccount, useChainId, usePublicClient, useReadContract, useSignTypedData, useSwitchChain, useWriteContract} from "wagmi";
import {PerpPriceChart} from "@/components/PerpPriceChart";
import {PerpV2LiquidationPanel} from "@/components/PerpV2LiquidationPanel";
import {apiGet, apiPost} from "@/lib/api";
import {arcTestnet, switchToArc} from "@/lib/arc";
import {userFacingPaymentError} from "@/lib/user-errors";
import {
  PERP_V2_ADDRESSES,
  PERP_V2_CLEARINGHOUSE_ABI,
  PERP_V2_CONFIGURED,
  PERP_V2_ERC20_ABI,
  PERP_V2_MARKETS,
  PERP_V2_ORDER_ABI,
  PERP_V2_ORDER_TYPES,
  PERP_V2_ORACLE_ABI,
  PERP_V2_USDC,
  parsePerpBaseQuantity,
  parsePerpPrice,
  serializePerpV2Order,
  type PerpV2Order
} from "@/lib/perps-v2";
import type {PerpMarket} from "@/lib/perps";

type MarketStatus = {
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
};

type Readiness = {
  configured: boolean;
  chainId: number;
  blockNumber?: string;
  globalReduceOnly?: boolean;
  markets: MarketStatus[];
  issues?: string[];
  accounting?: {
    collateralHeldUsdc: string;
    traderClaimsUsdc: string;
    collateralSolvent: boolean;
    insuranceActualReserveUsdc: string;
    insuranceAccountedReserveUsdc: string;
    insuranceSolvent: boolean;
  };
};
type OrderEntry = {order: Record<string, unknown>; orderHash: Hex; signature: Hex; remaining: string; createdAt: string};
type MatchProposal = {
  orderA: Record<string, unknown>;
  signatureA: Hex;
  orderB: Record<string, unknown>;
  signatureB: Hex;
  quantity: string;
  executionPrice: string;
  confirmation: string;
};
type OrderBook = {marketId: string; bids: OrderEntry[]; asks: OrderEntry[]; match: MatchProposal | null};
type ActivityEntry = {
  id: string;
  event: string;
  blockNumber: number;
  transactionHash: Hex;
  amountUsdc?: number;
  feeUsdc?: number;
  actor?: string | null;
  counterparty?: string | null;
  args: Record<string, string | number | boolean | null>;
};
type ActivityResponse = {wallet: string; events: ActivityEntry[]; indexedThroughBlock: number | null};
type MarketTrade = {id: string; blockNumber: number; blockTimestamp: number | null; transactionHash: Hex; aIsBuy: boolean; quantity: string; executionPrice: string; amountUsdc: number | null};
type MarketTradesResponse = {marketId: string; trades: MarketTrade[]; indexedThroughBlock: number | null};
type MarketStats = {marketId: string; volume24hUsdc: number; trades24h: number; lastTradePriceE8: string | null; lastTradeAt: number | null; totalIndexedFills: number; windowComplete: boolean; indexedThroughBlock: number | null};
type TabKey = "positions" | "orders" | "trades" | "history" | "liquidations";

const EMPTY_BOOK: OrderBook = {marketId: "", bids: [], asks: [], match: null};

export default function PerpsPage() {
  const {address, isConnected} = useAccount();
  const chainId = useChainId();
  const publicClient = usePublicClient({chainId: arcTestnet.id});
  const {writeContractAsync} = useWriteContract();
  const {signTypedDataAsync} = useSignTypedData();
  const {switchChainAsync} = useSwitchChain();
  const [selectedId, setSelectedId] = useState<Hex>(PERP_V2_MARKETS[0].id);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [readinessLoading, setReadinessLoading] = useState(true);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [book, setBook] = useState<OrderBook>(EMPTY_BOOK);
  const [bookLoading, setBookLoading] = useState(false);
  const [bookError, setBookError] = useState<string | null>(null);
  const [trades, setTrades] = useState<MarketTradesResponse | null>(null);
  const [stats, setStats] = useState<MarketStats | null>(null);
  const [activity, setActivity] = useState<ActivityResponse | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityUnavailable, setActivityUnavailable] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [size, setSize] = useState("0.001");
  const [limitPrice, setLimitPrice] = useState("");
  const [reduceOnly, setReduceOnly] = useState(false);
  const [depositAmount, setDepositAmount] = useState("10");
  const [withdrawAmount, setWithdrawAmount] = useState("0");
  const [busy, setBusy] = useState<string | null>(null);
  const [spot, setSpot] = useState({price: 0, change: 0});
  const [now, setNow] = useState(() => Date.now());
  const [activeTab, setActiveTab] = useState<TabKey>("positions");

  const market = PERP_V2_MARKETS.find((item) => item.id === selectedId) ?? PERP_V2_MARKETS[0];
  const status = readiness?.markets.find((item) => item.id.toLowerCase() === market.id.toLowerCase());
  const connectedAddress = address ?? zeroAddress;
  const walletActivity = activity?.wallet.toLowerCase() === address?.toLowerCase() ? activity : null;
  const onArc = chainId === arcTestnet.id;
  const configReady = PERP_V2_CONFIGURED && Boolean(readiness?.configured);
  const marketAcceptsOrders = Boolean(status?.listed && (status.enabled || status.reduceOnly));
  const markPrice = status ? Number(status.oraclePriceE8) / 1e8 : 0;
  const chartMarket: PerpMarket = {
    id: market.id,
    symbol: market.symbol,
    base: market.base,
    displayName: market.displayName,
    maxLeverage: status ? 10_000 / status.initialMarginBps : 0,
    binanceSymbol: market.binanceSymbol,
    maintenanceBps: status?.maintenanceMarginBps ?? 0,
    stalenessSeconds: 90
  };

  const readinessRefresh = useCallback(async () => {
    try {
      const value = await apiGet<Readiness>("/api/perps/v2/readiness");
      setReadiness(value);
      setReadinessError(null);
    } catch (error) {
      const message = userFacingPaymentError(error, "Perps status is temporarily unavailable.");
      setReadinessError(/cannot connect/i.test(message)
        ? "The Nexora API is not reachable. Start or restart the backend, then refresh market status."
        : "The Nexora API returned an error while loading Perps status. Check the backend terminal, then refresh.");
    } finally {
      setReadinessLoading(false);
    }
  }, []);

  const bookRefresh = useCallback(async (showLoading = false) => {
    if (showLoading) setBookLoading(true);
    try {
      const value = await apiGet<OrderBook>(`/api/perps/v2/book?marketId=${market.id}`);
      setBook(value);
      setBookError(null);
    } catch (error) {
      setBook(EMPTY_BOOK);
      const message = userFacingPaymentError(error, "The signed-order book is temporarily unavailable.");
      setBookError(/cannot connect/i.test(message)
        ? "Order book unavailable: start or restart the Nexora backend."
        : "Order book request failed. Check the backend terminal and retry.");
    } finally {
      if (showLoading) setBookLoading(false);
    }
  }, [market.id]);

  useEffect(() => {
    void readinessRefresh();
    const timer = window.setInterval(() => void readinessRefresh(), 20_000);
    return () => window.clearInterval(timer);
  }, [readinessRefresh]);

  useEffect(() => {
    void bookRefresh(true);
    const timer = window.setInterval(() => void bookRefresh(), 8_000);
    return () => window.clearInterval(timer);
  }, [bookRefresh]);

  useEffect(() => {
    let stopped = false;
    setTrades(null);
    setStats(null);
    const refresh = async () => {
      try {
        const [tradesResult, statsResult] = await Promise.all([
          apiGet<MarketTradesResponse>(`/api/perps/v2/trades?marketId=${market.id}&limit=40`),
          apiGet<MarketStats>(`/api/perps/v2/stats?marketId=${market.id}`)
        ]);
        if (!stopped) {
          setTrades(tradesResult);
          setStats(statsResult);
        }
      } catch {
        // Non-critical read; leave prior values and let the next tick retry.
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [market.id]);

  useEffect(() => {
    let stopped = false;
    if (!address) {
      setActivity(null);
      setActivityUnavailable(false);
      setActivityLoading(false);
      return;
    }
    setActivity(null);
    setActivityUnavailable(false);
    const refresh = async (initial = false) => {
      if (initial) setActivityLoading(true);
      try {
        const result = await apiGet<ActivityResponse>(`/api/perps/v2/activity?wallet=${encodeURIComponent(address)}&limit=30`);
        if (!stopped) {
          setActivity(result);
          setActivityUnavailable(false);
        }
      } catch {
        if (!stopped) setActivityUnavailable(true);
      } finally {
        if (!stopped) setActivityLoading(false);
      }
    };
    void refresh(true);
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [address]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setLimitPrice((current) => current || (markPrice > 0 ? markPrice.toFixed(2) : ""));
  }, [market.id, markPrice]);

  useEffect(() => {
    let closed = false;
    let socket: WebSocket | null = null;
    try {
      socket = new WebSocket(`wss://stream.binance.com:9443/ws/${market.binanceSymbol}@ticker`);
      socket.onmessage = (event) => {
        if (closed) return;
        try {
          const value = JSON.parse(String(event.data)) as {c?: string; P?: string};
          setSpot({price: Number(value.c ?? 0), change: Number(value.P ?? 0)});
        } catch {
          setSpot((current) => current);
        }
      };
    } catch {
      setSpot({price: 0, change: 0});
    }
    return () => {
      closed = true;
      socket?.close();
    };
  }, [market.binanceSymbol]);

  const oracleRead = useReadContract({
    address: PERP_V2_ADDRESSES.oracle,
    abi: PERP_V2_ORACLE_ABI,
    functionName: "getPriceUnchecked",
    args: [market.id],
    chainId: arcTestnet.id,
    query: {enabled: PERP_V2_CONFIGURED, refetchInterval: 10_000}
  });
  const walletBalanceRead = useReadContract({
    address: PERP_V2_USDC,
    abi: PERP_V2_ERC20_ABI,
    functionName: "balanceOf",
    args: [connectedAddress],
    chainId: arcTestnet.id,
    query: {enabled: isConnected && onArc}
  });
  const allowanceRead = useReadContract({
    address: PERP_V2_USDC,
    abi: PERP_V2_ERC20_ABI,
    functionName: "allowance",
    args: [connectedAddress, PERP_V2_ADDRESSES.collateral],
    chainId: arcTestnet.id,
    query: {enabled: isConnected && onArc && PERP_V2_CONFIGURED}
  });
  const collateralRead = useReadContract({
    address: PERP_V2_ADDRESSES.clearinghouse,
    abi: PERP_V2_CLEARINGHOUSE_ABI,
    functionName: "freeCollateral",
    args: [connectedAddress],
    chainId: arcTestnet.id,
    query: {enabled: isConnected && onArc && PERP_V2_CONFIGURED, refetchInterval: 10_000}
  });
  const positionRead = useReadContract({
    address: PERP_V2_ADDRESSES.clearinghouse,
    abi: PERP_V2_CLEARINGHOUSE_ABI,
    functionName: "positions",
    args: [connectedAddress, market.id],
    chainId: arcTestnet.id,
    query: {enabled: isConnected && onArc && PERP_V2_CONFIGURED, refetchInterval: 10_000}
  });
  const minNonceRead = useReadContract({
    address: PERP_V2_ADDRESSES.orderSettlement,
    abi: PERP_V2_ORDER_ABI,
    functionName: "minValidNonce",
    args: [connectedAddress],
    chainId: arcTestnet.id,
    query: {enabled: isConnected && onArc && PERP_V2_CONFIGURED}
  });

  const balance = bigIntValue(walletBalanceRead.data);
  const allowance = bigIntValue(allowanceRead.data);
  const freeCollateral = bigIntValue(collateralRead.data);
  const positionTuple = positionRead.data as readonly [bigint, bigint, bigint] | undefined;
  const positionQuantity = positionTuple?.[0] ?? 0n;
  const positionMargin = positionTuple?.[1] ?? 0n;
  const entryValueRaw = positionTuple?.[2] ?? 0n;
  const oracleTuple = oracleRead.data as readonly [bigint, bigint] | undefined;
  const oraclePrice = Number(oracleTuple?.[0] ?? 0n) / 1e8;
  const oracleUpdatedAt = Number(oracleTuple?.[1] ?? 0n);
  const liveOracleFresh = oracleUpdatedAt > 0 && now / 1000 - oracleUpdatedAt <= 90;
  const oracleFresh = Boolean(status?.oracleFresh && liveOracleFresh);
  const readableBalance = formatUsdc(balance);
  const amountToDeposit = parseUsdc(depositAmount);
  const amountToWithdraw = parseUsdc(withdrawAmount);
  const parsedQuantity = parsePerpBaseQuantity(size);
  const parsedPrice = parsePerpPrice(limitPrice);
  const orderNotional = parsedQuantity && parsedPrice ? (parsedQuantity * parsedPrice + 999_999_999_999n) / 1_000_000_000_000n : 0n;
  const initialMargin = status ? ceilDiv(orderNotional * BigInt(status.initialMarginBps), 10_000n) : 0n;
  const tradeFee = status ? ceilDiv(orderNotional * BigInt(status.tradeFeeBps), 10_000n) : 0n;
  const proposedRiskIncrease = positionQuantity === 0n
    || ((positionQuantity > 0n) === (side === "buy"))
    || parsedQuantity > abs(positionQuantity);
  const protocolReduceOnly = Boolean(readiness?.globalReduceOnly || status?.reduceOnly);
  const marketStatusLabel = !status
    ? readinessLoading ? "Loading market status" : "Status unavailable"
    : !status.listed ? "Market not listed"
      : !status.enabled && !status.reduceOnly ? "Market paused"
        : protocolReduceOnly ? "Reduce-only mode"
          : !oracleFresh ? "Oracle stale"
            : "Market live";
  const orderCanReducePosition = positionQuantity !== 0n
    && ((positionQuantity > 0n && side === "sell") || (positionQuantity < 0n && side === "buy"))
    && parsedQuantity > 0n
    && parsedQuantity <= abs(positionQuantity);
  const reduceOnlyControlAllowsOrder = (protocolReduceOnly || reduceOnly) ? orderCanReducePosition : true;
  const accountingHealthy = Boolean(readiness?.accounting?.collateralSolvent && readiness.accounting.insuranceSolvent);
  const displayedInitialMargin = proposedRiskIncrease ? initialMargin : 0n;
  const positionNotional = positionQuantity !== 0n && oraclePrice > 0
    ? Number(abs(positionQuantity) * (oracleTuple?.[0] ?? 0n) / 1_000_000_000_000n) / 1e6
    : 0;
  const unrealizedPnl = positionQuantity === 0n || !oracleTuple?.[0]
    ? 0n
    : calculatePnl(positionQuantity, entryValueRaw, oracleTuple[0]);
  const equity = BigInt(positionMargin) + unrealizedPnl;
  const myOrders = useMemo(
    () => [...book.bids, ...book.asks].filter((entry) => String(entry.order.trader).toLowerCase() === address?.toLowerCase()),
    [address, book]
  );

  async function confirmTx(hash: Hex, label: string) {
    toast.loading(`${label} submitted`, {id: hash});
    if (!publicClient) throw new Error("Arc Testnet RPC is unavailable. The transaction status could not be confirmed.");
    const receipt = await publicClient.waitForTransactionReceipt({hash});
    if (receipt.status !== "success") throw new Error("Transaction reverted. No successful state change was recorded.");
    toast.success(`${label} confirmed`, {id: hash});
  }

  async function runWalletAction(label: string, action: () => Promise<void>) {
    setBusy(label);
    setPageError(null);
    try {
      if (!isConnected) throw new Error("Connect a wallet to continue.");
      if (!onArc) throw new Error("Switch your wallet to Arc Testnet before continuing.");
      await action();
    } catch (error) {
      const message = userFacingPaymentError(error, `${label} could not be completed. No funds were moved unless the transaction was confirmed.`);
      setPageError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  async function switchNetwork() {
    try {
      await switchChainAsync({chainId: arcTestnet.id});
    } catch (error) {
      if (/4902|unrecognized chain|chain has not been added/i.test(String(error))) {
        await switchToArc();
        return;
      }
      const message = userFacingPaymentError(error, "Could not switch to Arc Testnet.");
      setPageError(message);
    }
  }

  async function deposit() {
    await runWalletAction("Deposit", async () => {
      if (amountToDeposit <= 0n) throw new Error("Enter a deposit amount greater than zero.");
      if (balance < amountToDeposit) throw new Error("Wallet USDC balance is below the requested deposit amount.");
      if (allowance < amountToDeposit) {
        const approveHash = await writeContractAsync({
          address: PERP_V2_USDC,
          abi: PERP_V2_ERC20_ABI,
          functionName: "approve",
          args: [PERP_V2_ADDRESSES.collateral, amountToDeposit],
          chainId: arcTestnet.id
        });
        await confirmTx(approveHash, "USDC approval");
      }
      const hash = await writeContractAsync({
        address: PERP_V2_ADDRESSES.clearinghouse,
        abi: PERP_V2_CLEARINGHOUSE_ABI,
        functionName: "depositMargin",
        args: [amountToDeposit],
        chainId: arcTestnet.id
      });
      await confirmTx(hash, "Margin deposit");
      await Promise.all([walletBalanceRead.refetch(), allowanceRead.refetch(), collateralRead.refetch()]);
    });
  }

  async function withdraw() {
    await runWalletAction("Withdraw", async () => {
      if (amountToWithdraw <= 0n) throw new Error("Enter a withdrawal amount greater than zero.");
      if (freeCollateral < amountToWithdraw) throw new Error("Withdrawal exceeds free collateral.");
      const hash = await writeContractAsync({
        address: PERP_V2_ADDRESSES.clearinghouse,
        abi: PERP_V2_CLEARINGHOUSE_ABI,
        functionName: "withdrawMargin",
        args: [amountToWithdraw],
        chainId: arcTestnet.id
      });
      await confirmTx(hash, "Margin withdrawal");
      await Promise.all([walletBalanceRead.refetch(), collateralRead.refetch()]);
    });
  }

  async function submitOrder() {
    if (!address) {
      setPageError("Connect a self-custody wallet to sign an order.");
      return;
    }
    if (!onArc) {
      setPageError("Switch your wallet to Arc Testnet before signing.");
      return;
    }
    if (!configReady) {
      setPageError("Perps safety checks are unavailable or failed. The order was not signed.");
      return;
    }
    if (!status || !marketAcceptsOrders) {
      setPageError(!status ? "Onchain market status is unavailable. The order was not signed." : "This market is paused. The order was not signed.");
      return;
    }
    if ((protocolReduceOnly || reduceOnly) && !orderCanReducePosition) {
      setPageError("Reduce-only mode requires an order that decreases your existing position without flipping it.");
      return;
    }
    if (proposedRiskIncrease && !accountingHealthy) {
      setPageError("Onchain accounting is not healthy or has not been verified. Risk-increasing orders are disabled; withdrawals remain available if the contracts are correctly configured.");
      return;
    }
    if (proposedRiskIncrease && !oracleFresh) {
      setPageError("Risk-increasing orders require a fresh Arc oracle. The order was not signed.");
      return;
    }
    if (parsedQuantity <= 0n || parsedPrice <= 0n) {
      setPageError("Enter a positive size and limit price.");
      return;
    }
    if (orderNotional > BigInt(status.maxPositionNotionalUsdc)) {
      setPageError("The order exceeds the current per-position notional limit.");
      return;
    }

    setBusy("sign-order");
    setPageError(null);
    try {
      const block = await publicClient?.getBlock({blockTag: "latest"});
      if (!block) throw new Error("Arc Testnet is not responding. Try again shortly.");
      const random = new Uint16Array(1);
      window.crypto.getRandomValues(random);
      const randomBits = BigInt(random[0]! & 4095);
      const clockNonce = BigInt(Date.now()) * 4096n + randomBits;
      const storageKey = `nexora:perps-v2:nonce:${address.toLowerCase()}`;
      const storedNonce = BigInt(window.localStorage.getItem(storageKey) ?? "0");
      const minNonce = bigIntValue(minNonceRead.data);
      let nonce = clockNonce > storedNonce ? clockNonce : storedNonce + 1n;
      if (nonce < minNonce) nonce = minNonce;
      window.localStorage.setItem(storageKey, nonce.toString());

      const order: PerpV2Order = {
        trader: address,
        marketId: market.id,
        isBuy: side === "buy",
        quantity: parsedQuantity,
        limitPrice: parsedPrice,
        nonce,
        expiry: block.timestamp + 60n * 60n,
        maxFeeBps: status.tradeFeeBps,
        reduceOnly
      };
      const signature = await signTypedDataAsync({
        domain: {
          name: "NexoraPerp",
          version: "2",
          chainId: arcTestnet.id,
          verifyingContract: PERP_V2_ADDRESSES.orderSettlement
        },
        types: PERP_V2_ORDER_TYPES,
        primaryType: "Order",
        message: order
      });
      const response = await apiPost<{accepted: boolean; duplicate: boolean; orderHash: Hex}>("/api/perps/v2/orders", {
        order: serializePerpV2Order(order),
        signature
      });
      if (!response.accepted) throw new Error("The signed order was not accepted by the relay.");
      toast.success("Order signed and added to the testnet relay. No trade has settled yet.");
      await bookRefresh(true);
    } catch (error) {
      const message = userFacingPaymentError(error, "Could not sign or publish the order. No trade was executed.");
      setPageError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  async function cancelOrder(entry: OrderEntry) {
    await runWalletAction("Cancel order", async () => {
      const nonce = BigInt(String(entry.order.nonce));
      const hash = await writeContractAsync({
        address: PERP_V2_ADDRESSES.orderSettlement,
        abi: PERP_V2_ORDER_ABI,
        functionName: "cancelNonce",
        args: [nonce],
        chainId: arcTestnet.id
      });
      await confirmTx(hash, "Order cancellation");
      try {
        await apiPost("/api/perps/v2/orders/cancellation/reconcile", {trader: address, nonce: nonce.toString()});
        await bookRefresh(true);
      } catch {
        toast("Cancellation is confirmed onchain. The relay book may take a moment to remove the canceled order; the contract will reject any later fill.");
      }
    });
  }

  async function settleMatch() {
    const proposal = book.match;
    if (!proposal) return;
    await runWalletAction("Settle match", async () => {
      const orderA = decodeOrder(proposal.orderA);
      const orderB = decodeOrder(proposal.orderB);
      const matchArgs = [orderA, proposal.signatureA, orderB, proposal.signatureB, BigInt(proposal.quantity), BigInt(proposal.executionPrice)] as const;
      if (!publicClient) throw new Error("Arc Testnet RPC is unavailable. Try again shortly.");
      await publicClient.simulateContract({
        account: address,
        address: PERP_V2_ADDRESSES.orderSettlement,
        abi: PERP_V2_ORDER_ABI,
        functionName: "executeMatch",
        args: matchArgs
      });
      const hash = await writeContractAsync({
        address: PERP_V2_ADDRESSES.orderSettlement,
        abi: PERP_V2_ORDER_ABI,
        functionName: "executeMatch",
        args: matchArgs,
        chainId: arcTestnet.id
      });
      await confirmTx(hash, "Matched trade");
      await Promise.all([bookRefresh(true), collateralRead.refetch(), positionRead.refetch()]);
    });
  }

  const hasRiskMargin = !proposedRiskIncrease || freeCollateral >= initialMargin + tradeFee;
  const canSubmitOrder = isConnected && onArc && configReady && marketAcceptsOrders && reduceOnlyControlAllowsOrder
    && (!proposedRiskIncrease || (oracleFresh && accountingHealthy)) && hasRiskMargin && busy === null;
  const canDeposit = isConnected && onArc && configReady && accountingHealthy && balance >= amountToDeposit && amountToDeposit > 0n && busy === null;
  const canWithdraw = isConnected && onArc && configReady && freeCollateral >= amountToWithdraw && amountToWithdraw > 0n && busy === null;

  const bestBidE8 = book.bids[0] ? BigInt(String(book.bids[0].order.limitPrice)) : null;
  const bestAskE8 = book.asks[0] ? BigInt(String(book.asks[0].order.limitPrice)) : null;
  const spread = bestBidE8 !== null && bestAskE8 !== null ? Number(bestAskE8 - bestBidE8) / 1e8 : null;

  const statusDots: StatusDot[] = [
    {good: configReady, label: configReady ? "Contracts connected" : "Contracts not configured"},
    {good: onArc, label: onArc ? "Arc Testnet" : isConnected ? "Switch to Arc Testnet" : "Connect a wallet"},
    {good: Boolean(status && marketAcceptsOrders && (!proposedRiskIncrease || (oracleFresh && accountingHealthy))), label: !status ? marketStatusLabel : !marketAcceptsOrders ? marketStatusLabel : protocolReduceOnly ? "Reduce-only mode" : proposedRiskIncrease && !accountingHealthy ? "Accounting check failed" : proposedRiskIncrease && !oracleFresh ? "Oracle stale" : "Risk checks clear"},
    ...(configReady ? [{good: accountingHealthy, label: accountingHealthy ? "Accounting backed" : "Accounting check failed"}] : [])
  ];

  const primaryWarning: React.ReactNode = readinessError ? (
    <p>{readinessError}</p>
  ) : !configReady ? (
    <div>
      <p>The Perps deployment did not pass its Arc Testnet wiring checks. All contract actions remain disabled.</p>
      {readiness?.issues?.length ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] text-amber-100/70">
          {readiness.issues.map((issue) => <li key={issue}>{issue}</li>)}
        </ul>
      ) : (
        <p className="mt-1 text-[13px] text-amber-100/70">Contract addresses or the readiness endpoint are unavailable.</p>
      )}
    </div>
  ) : readiness?.issues?.length ? (
    <div>
      <p>Safety checks found an accounting or market-configuration issue. Risk-increasing trades and new deposits are disabled; withdrawals remain available if the deployed contracts are wired correctly.</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] text-amber-100/70">
        {readiness.issues.map((issue) => <li key={issue}>{issue}</li>)}
      </ul>
    </div>
  ) : !status ? (
    <p>{readinessLoading ? "Loading the selected market's onchain configuration." : `No onchain configuration was returned for ${market.symbol}. Trading stays disabled until market status loads.`}</p>
  ) : !marketAcceptsOrders ? (
    <p>This market is paused. It can accept fills only after its risk configuration is enabled by the configured owner.</p>
  ) : proposedRiskIncrease && !accountingHealthy ? (
    <p>Onchain collateral or insurance accounting could not be verified as solvent. Risk-increasing orders and new deposits are unavailable; withdrawals remain enabled.</p>
  ) : proposedRiskIncrease && !oracleFresh ? (
    <p>The Arc oracle report is stale. Risk-increasing orders are unavailable until a fresh report is observed onchain; valid reductions may still be submitted.</p>
  ) : null;

  const warnings: StatusWarning[] = [];
  if (primaryWarning) warnings.push({tone: "amber", content: primaryWarning});
  if (configReady && readiness?.accounting && BigInt(readiness.accounting.insuranceActualReserveUsdc) === 0n) {
    warnings.push({tone: "amber", content: <p><b className="text-amber-100">Insurance reserve is empty.</b> The reserve currently holds 0 USDC. A fill that requires insurance to cover a trader shortfall will revert; keep market risk conservative and fund the reserve before expanding test activity.</p>});
  }
  warnings.push({tone: "rose", content: <p><span className="font-semibold text-rose-100">Testnet risk notice.</span> This build supports isolated USDC positions, signed limit orders, and peer-to-peer funding. Partial/automatic liquidation, a market-maker backstop, and independent audits are not implemented. Testnet collateral has no production value; do not treat this as a mainnet-ready exchange.</p>});
  const readinessNotice = readinessError
    ?? (!readinessLoading && !configReady ? readiness?.issues?.join(" · ") ?? "Perps contract wiring could not be verified. Trading remains disabled."
      : !readinessLoading && !status ? `No onchain market status was returned for ${market.symbol}. Trading remains disabled.` : null);

  return (
    <div className="animate-fade-in space-y-3 pb-8">
      <section className="rounded-2xl border border-white/[0.08] bg-[#0d0d16]/90">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-3 py-3 sm:px-4">
          <div className="flex items-center gap-3">
            <MarketSwitcher markets={PERP_V2_MARKETS} selectedId={selectedId} readiness={readiness} onSelect={(id) => {setSelectedId(id); setLimitPrice("");}} />
            <p className="hidden min-w-0 truncate text-[13px] text-slate-500 lg:block">{market.displayName} · USDC perp</p>
          </div>

          <TickerDivider />

          <div className="flex items-baseline gap-2">
            <span className="font-mono text-xl font-semibold tabular-nums text-white sm:text-2xl">{markPrice > 0 ? usd(markPrice) : readinessLoading ? "Loading…" : "Unavailable"}</span>
            <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-500">mark</span>
          </div>

          <TickerDivider />

          <div className="flex items-center gap-2">
            <div className="flex flex-col">
              <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-500">Binance ref.</span>
              <span className="font-mono text-[13px] tabular-nums text-slate-200">{spot.price > 0 ? usd(spot.price) : "—"}</span>
            </div>
            {spot.price > 0 && (
              <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[13px] font-semibold tabular-nums ${spot.change >= 0 ? "bg-emerald-300/10 text-emerald-300" : "bg-rose-300/10 text-rose-300"}`}>
                {spot.change >= 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
                {spot.change >= 0 ? "+" : ""}{spot.change.toFixed(2)}%
              </span>
            )}
          </div>

          <TickerDivider />

          <div className="hidden flex-wrap items-center gap-x-5 gap-y-2 md:flex">
            <TickerStat label="Open interest" value={status ? usdCompact(Number(formatUnits(BigInt(status.openInterestUsdc), 6))) : readinessLoading ? "Loading" : "Unavailable"} />
            <TickerStat label="24h vol" value={stats ? stats.windowComplete ? usdCompact(stats.volume24hUsdc) : "Indexing" : readinessLoading ? "Loading" : "Unavailable"} />
            <TickerStat label="Max lev" value={status ? `${(10_000 / status.initialMarginBps).toFixed(1)}x` : readinessLoading ? "Loading" : "Unavailable"} />
            <TickerStat label="Init margin" value={status ? `${(status.initialMarginBps / 100).toFixed(2)}%` : readinessLoading ? "Loading" : "Unavailable"} />
            <TickerStat label="Maint." value={status ? `${(status.maintenanceMarginBps / 100).toFixed(2)}%` : readinessLoading ? "Loading" : "Unavailable"} />
            <TickerStat label="Fee/side" value={status ? `${(status.tradeFeeBps / 100).toFixed(2)}%` : readinessLoading ? "Loading" : "Unavailable"} />
            <TickerStat label={status ? `Funding/${formatInterval(status.fundingIntervalSeconds)}` : "Funding"} value={status ? formatFundingRate(status.fundingRateWad) : readinessLoading ? "Loading" : "Unavailable"} tone={status && Number(status.fundingRateWad) !== 0 ? (Number(status.fundingRateWad) > 0 ? "down" : "up") : "normal"} />
            <TickerStat label="Next funding" value={status ? formatCountdown(status.nextFundingAt, now) : readinessLoading ? "Loading" : "Unavailable"} />
            <TickerStat label="Oracle" value={status?.oracleAgeSeconds === null || status?.oracleAgeSeconds === undefined ? readinessLoading ? "Loading" : "Unavailable" : `${status.oracleAgeSeconds}s`} tone={oracleFresh ? "up" : "down"} />
          </div>

          <div className="ml-auto flex items-center gap-2.5">
            <span className="hidden rounded-full border border-white/[0.08] px-2 py-1 font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400 sm:inline">Testnet</span>
            {isConnected && (
              <div className="hidden text-right sm:block">
                <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-500">Wallet</span>
                <p className="font-mono text-[13px] tabular-nums text-slate-200">{readableBalance} USDC</p>
              </div>
            )}
            <StatusCluster dots={statusDots} warnings={warnings} onRefresh={() => {setPageError(null); void readinessRefresh(); void bookRefresh(true);}} />
          </div>
        </div>
      </section>

      {readinessNotice && (
        <div role="alert" className="flex items-start gap-3 border border-amber-300/20 bg-amber-300/[0.055] px-4 py-3 text-sm text-amber-100/90">
          <AlertTriangle className="mt-0.5 shrink-0 text-amber-300" size={18} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-amber-100">{readinessError ? "Market status unavailable" : "Perps checks need attention"}</p>
            <p className="mt-1 text-[13px] leading-5">{readinessNotice}</p>
          </div>
          <button type="button" onClick={() => void readinessRefresh()} className="inline-flex min-h-10 items-center gap-2 border border-amber-200/20 px-3 text-[13px] font-semibold text-amber-100 hover:bg-amber-100/10" aria-label="Retry market status"><RefreshCw size={14} /> Retry</button>
        </div>
      )}

      {pageError && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-300/20 bg-amber-300/[0.055] px-4 py-2.5 text-sm text-amber-100/90">
          <AlertTriangle className="mt-0.5 shrink-0 text-amber-300" size={16} />
          <p className="min-w-0 flex-1">{pageError}</p>
          <button type="button" onClick={() => {setPageError(null); void readinessRefresh(); void bookRefresh(true);}} className="rounded-lg p-1 text-amber-100/70 hover:bg-white/5 hover:text-white" aria-label="Dismiss and refresh"><RefreshCw size={15} /></button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_308px_360px] xl:grid-rows-[auto_minmax(0,1fr)]">
        <section className="min-w-0 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#0d0d16]/90 xl:col-start-1 xl:row-start-1">
          <div className="p-2 sm:p-3">
            <PerpPriceChart market={chartMarket} livePrice={spot.price} oraclePrice={oraclePrice} />
          </div>
        </section>

        <div className="flex flex-col gap-3 xl:col-start-3 xl:row-start-1 xl:row-span-2">
          <section className="rounded-2xl border border-white/[0.1] bg-[#0d0d16]/95 p-4 shadow-[0_24px_70px_rgba(0,0,0,0.25)]">
            <div className="flex items-start justify-between"><div><PanelLabel>Place a limit order</PanelLabel><p className="mt-2 text-[13px] text-slate-500">EIP-712 signature · no transfer authorization</p></div><Activity size={16} className="text-orchid/70" /></div>
            <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-white/[0.08] bg-black/20 p-1">
              <button type="button" onClick={() => setSide("buy")} aria-pressed={side === "buy"} className={`rounded-lg py-2 text-[13px] font-semibold transition ${side === "buy" ? "bg-emerald-300/15 text-emerald-100" : "text-slate-500 hover:text-white"}`}>Buy / Long</button>
              <button type="button" onClick={() => setSide("sell")} aria-pressed={side === "sell"} className={`rounded-lg py-2 text-[13px] font-semibold transition ${side === "sell" ? "bg-rose-300/15 text-rose-100" : "text-slate-500 hover:text-white"}`}>Sell / Short</button>
            </div>
            <div className="mt-4 space-y-3">
              <Field label={`Limit price · USDC per ${market.base}`} value={limitPrice} onChange={setLimitPrice} suffix="USDC" />
              <Field label={`Order size · ${market.base}`} value={size} onChange={setSize} suffix={market.base} />
              <label className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 text-[13px] text-slate-300"><input type="checkbox" checked={reduceOnly} onChange={(event) => setReduceOnly(event.target.checked)} className="mt-0.5 accent-violet-400" /><span><b className="font-semibold text-white">Reduce only</b><span className="mt-1 block text-[12px] leading-4 text-slate-500">The onchain engine rejects a fill that increases or flips this position.</span></span></label>
              <div className="space-y-2 rounded-xl border border-white/[0.07] bg-black/20 p-3 text-[13px]">
                <PreviewRow label="Estimated notional" value={`${formatUsdc(orderNotional)} USDC`} />
                <PreviewRow label="Initial margin required" value={`${formatUsdc(displayedInitialMargin)} USDC`} />
                <PreviewRow label="Fee at current market rate" value={`${formatUsdc(tradeFee)} USDC`} />
                <PreviewRow label="Available free collateral" value={`${formatUsdc(freeCollateral)} USDC`} />
              </div>
              {!isConnected ? <p className="rounded-lg bg-white/[0.035] px-3 py-2 text-[12px] leading-4 text-slate-500">Connect your Rabby, MetaMask, or other self-custody wallet.</p> : !onArc ? <button type="button" onClick={() => void switchNetwork()} className="secondary-button min-h-11 w-full px-3 py-2 text-[13px]">Switch to Arc Testnet</button> : null}
              <button type="button" onClick={() => void submitOrder()} disabled={!canSubmitOrder || parsedQuantity <= 0n || parsedPrice <= 0n} className="action-button min-h-12 w-full px-4 py-2.5 text-sm">
                {busy === "sign-order" ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
                {!configReady ? readinessLoading ? "Loading safety checks…" : "Safety checks failed" : !status ? readinessLoading ? "Loading market status…" : "Market status unavailable" : !marketAcceptsOrders ? "Market paused" : (protocolReduceOnly || reduceOnly) && !orderCanReducePosition ? "Reduce-only mode" : proposedRiskIncrease && !accountingHealthy ? "Accounting check failed" : proposedRiskIncrease && !oracleFresh ? "Waiting for fresh oracle" : busy === "sign-order" ? "Sign and publish order…" : `Sign ${side === "buy" ? "buy" : "sell"} order`}
              </button>
              {status && proposedRiskIncrease && !oracleFresh && <p className="border-l-2 border-amber-300/50 pl-3 text-[13px] leading-5 text-amber-100/80">{market.base} is enabled, but risk-increasing orders are locked because the Arc oracle report is stale ({status.oracleAgeSeconds ?? "unknown"}s old). A fresh onchain report is required before signing.</p>}
              {proposedRiskIncrease && parsedQuantity > 0n && parsedPrice > 0n && !hasRiskMargin && <p className="text-[12px] text-amber-200">Not enough free collateral for the estimated initial margin and fee. Deposit margin before placing an opening order.</p>}
              {(protocolReduceOnly || reduceOnly) && parsedQuantity > 0n && !orderCanReducePosition && <p className="text-[12px] text-amber-200">Reduce-only mode requires the opposite side and a size no larger than your current position.</p>}
              <p className="text-[12px] leading-4 text-slate-500">Signing publishes an order to the relay but does not move funds or guarantee a fill. A matched execution is a separate onchain transaction. Collateral is checked again atomically at settlement.</p>
            </div>
          </section>

          <section className="rounded-2xl border border-white/[0.09] bg-[#0d0d16]/90 p-4">
            <div className="flex items-center justify-between"><div><PanelLabel>Your account</PanelLabel><p className="mt-2 text-[13px] text-slate-500">Positions and balances read from Arc contracts</p></div><ShieldCheck size={16} className="text-orchid/70" /></div>
            {!isConnected ? <p className="mt-4 text-sm text-slate-400">Connect a self-custody wallet to view collateral and positions.</p> : <>
              <div className="mt-4 grid grid-cols-2 gap-2"><AccountMetric label="Free collateral" value={`${formatUsdc(freeCollateral)} USDC`} /><AccountMetric label="Position equity" value={`${formatSignedUsdc(equity)} USDC`} /></div>
              <div className="mt-4 grid gap-3 border-t border-white/[0.07] pt-4">
                <label className="block"><span className="text-[12px] font-semibold uppercase tracking-wider text-slate-500">Deposit USDC</span><input value={depositAmount} onChange={(event) => setDepositAmount(event.target.value)} inputMode="decimal" className="field mt-1.5 min-h-10 w-full px-3 py-2 text-sm" /></label>
                <button type="button" onClick={() => void deposit()} disabled={!canDeposit} className="secondary-button min-h-10 w-full px-3 py-2 text-[13px]">{busy === "Deposit" ? <Loader2 size={14} className="animate-spin" /> : <ArrowDownToLine size={14} />} {allowance < amountToDeposit ? "Approve + deposit" : "Deposit margin"}</button>
                <label className="block"><span className="text-[12px] font-semibold uppercase tracking-wider text-slate-500">Withdraw free collateral</span><input value={withdrawAmount} onChange={(event) => setWithdrawAmount(event.target.value)} inputMode="decimal" className="field mt-1.5 min-h-10 w-full px-3 py-2 text-sm" /></label>
                <button type="button" onClick={() => void withdraw()} disabled={!canWithdraw} className="secondary-button min-h-10 w-full px-3 py-2 text-[13px]">{busy === "Withdraw" ? <Loader2 size={14} className="animate-spin" /> : <ArrowUpFromLine size={14} />} Withdraw</button>
              </div>
              <p className="mt-2 text-[12px] leading-4 text-slate-500">USDC is the Arc gas asset and collateral token. The wallet balance shown above is one balance, not gas plus ERC-20 balances.</p>
            </>}
          </section>

          <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
            <div className="flex items-center gap-2"><ShieldAlert size={14} className="text-amber-200/80" /><PanelLabel tone="amber">Risk controls in this build</PanelLabel></div>
            <ul className="mt-3 space-y-2 text-[12px] leading-4 text-slate-500">
              <li>• 2x maximum leverage and per-market exposure caps are enforced onchain.</li>
              <li>• New exposure requires a fresh Arc oracle report and bounded execution price.</li>
              <li>• Agent policy is an extra spend guard; it does not replace protocol margin checks.</li>
              <li>• The relay is untrusted: settlement contract re-verifies signatures, nonce, expiry, limits and fill bounds.</li>
            </ul>
            <div className="mt-3 flex items-center gap-2 border-t border-white/[0.07] pt-3 text-[12px] text-slate-500"><Clock3 size={13} /> Oracle: {status?.oracleAgeSeconds === null || status?.oracleAgeSeconds === undefined ? "not yet observed" : `${status.oracleAgeSeconds}s old`} · refreshed from Arc state</div>
            {chainId !== arcTestnet.id && isConnected && <div className="mt-3 flex items-center gap-2 text-[12px] text-amber-200"><X size={13} /> Wrong network. Transactions are disabled.</div>}
          </section>
        </div>

        <div className="flex flex-col gap-3 xl:col-start-2 xl:row-start-1 xl:row-span-2">
          <section className="rounded-2xl border border-white/[0.09] bg-[#0d0d16]/90 p-4">
            <div className="flex items-center justify-between">
              <div><PanelLabel>Order book</PanelLabel><p className="mt-2 text-[13px] text-slate-500">Signed relay · not collateral reservations</p></div>
              <button type="button" onClick={() => void bookRefresh(true)} className="rounded-lg border border-white/10 p-2 text-slate-400 hover:text-white" aria-label="Refresh order book"><RefreshCw size={14} className={bookLoading ? "animate-spin" : ""} /></button>
            </div>
            {bookError && <p role="status" className="mt-3 border border-amber-300/15 bg-amber-300/[0.04] px-3 py-2 text-[13px] leading-5 text-amber-100/80">{bookError}</p>}
            <div className="mt-3 max-h-[440px] overflow-y-auto scrollbar-hide xl:max-h-[calc(100vh-20rem)]">
              {book.bids.length || book.asks.length ? (
                <DepthLadder bids={book.bids} asks={book.asks} markPrice={markPrice} spread={spread} onPriceClick={setLimitPrice} />
              ) : bookLoading ? (
                <p className="flex items-center justify-center gap-2 py-6 text-[13px] text-slate-500"><Loader2 size={13} className="animate-spin" /> Loading order book…</p>
              ) : bookError ? null : (
                <p className="rounded-xl border border-dashed border-white/[0.1] px-3 py-5 text-center text-[13px] text-slate-500">No signed orders in this market yet.</p>
              )}
            </div>
          </section>
          {book.match && <MatchProposalCard match={book.match} base={market.base} busy={busy === "Settle match"} disabled={!isConnected || !onArc || !configReady || busy !== null} onSettle={() => void settleMatch()} />}
        </div>

        <section className="min-w-0 rounded-2xl border border-white/[0.09] bg-[#0d0d16]/90 xl:col-start-1 xl:row-start-2">
          <div className="px-4 pt-3">
            <TabStrip active={activeTab} onSelect={setActiveTab} ordersCount={myOrders.length} />
          </div>
          <div className="max-h-[460px] overflow-y-auto p-4 scrollbar-hide">
            {activeTab === "positions" && (
              !isConnected ? <p className="text-sm text-slate-400">Connect a self-custody wallet to view collateral and positions.</p>
                : positionQuantity !== 0n ? <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 sm:max-w-md">
                    <div className="flex items-center justify-between"><span className={`rounded-full px-2 py-1 text-[12px] font-bold uppercase ${positionQuantity > 0n ? "bg-emerald-300/10 text-emerald-200" : "bg-rose-300/10 text-rose-200"}`}>{positionQuantity > 0n ? "Long" : "Short"}</span><span className="font-mono text-[13px] tabular-nums text-slate-300">{formatBase(abs(positionQuantity))} {market.base}</span></div>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-[13px]"><AccountMetric label="Position notional" value={`${positionNotional.toLocaleString("en-US", {maximumFractionDigits: 2})} USDC`} /><AccountMetric label="Unrealized PnL" value={`${formatSignedUsdc(unrealizedPnl)} USDC`} tone={unrealizedPnl >= 0n ? "up" : "down"} /></div>
                  </div>
                  : <p className="rounded-xl border border-dashed border-white/[0.1] px-3 py-4 text-center text-[13px] text-slate-500 sm:max-w-md">No open position in {market.base}.</p>
            )}
            {activeTab === "orders" && (
              myOrders.length ? <div className="divide-y divide-white/[0.06]">{myOrders.map((entry) => <div key={entry.orderHash} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="flex items-center gap-3"><span className={`rounded-full px-2 py-1 text-[12px] font-bold uppercase ${entry.order.isBuy ? "bg-emerald-300/10 text-emerald-200" : "bg-rose-300/10 text-rose-200"}`}>{entry.order.isBuy ? "Buy" : "Sell"}</span><span className="text-[13px] text-slate-300">{formatBase(BigInt(entry.remaining))} {market.base} <span className="text-slate-500">@ {usd(Number(BigInt(String(entry.order.limitPrice))) / 1e8)}</span></span><span className="hidden text-[12px] text-slate-600 sm:inline">nonce {String(entry.order.nonce)}</span></div>
                <button type="button" onClick={() => void cancelOrder(entry)} disabled={!isConnected || !onArc || busy !== null} className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300/15 px-2.5 py-1.5 text-[12px] font-semibold text-rose-200 hover:bg-rose-300/10 disabled:opacity-40">{busy === "Cancel order" ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />} Cancel</button>
              </div>)}</div> : <p className="text-[13px] text-slate-500">No open orders from this wallet in the relay.</p>
            )}
            {activeTab === "trades" && (
              <>
                <div className="mb-2 flex items-center justify-between">
                  <p className="font-mono text-[12px] uppercase tracking-[0.18em] text-slate-500">Market-wide · indexed fills</p>
                  {stats ? <span className="rounded-full border border-white/[0.08] px-2.5 py-1 text-[12px] text-slate-400">{stats.trades24h} in 24h · {usdCompact(stats.volume24hUsdc)}</span> : null}
                </div>
                {!trades ? <p className="flex items-center gap-2 text-[13px] text-slate-500"><Loader2 size={13} className="animate-spin" /> Loading trades…</p>
                  : trades.trades.length === 0 ? <p className="rounded-xl border border-dashed border-white/[0.1] px-3 py-4 text-center text-[13px] text-slate-500">No settled trades indexed for {market.base} yet.</p>
                    : <div className="divide-y divide-white/[0.06]">{trades.trades.map((trade) => (
                        <div key={trade.id} className="flex items-center justify-between gap-3 py-2 font-mono text-[13px] tabular-nums">
                          <span className={`w-10 shrink-0 font-semibold uppercase ${trade.aIsBuy ? "text-emerald-300" : "text-rose-300"}`}>{trade.aIsBuy ? "Buy" : "Sell"}</span>
                          <span className={trade.aIsBuy ? "text-emerald-300" : "text-rose-300"}>{usd(Number(BigInt(trade.executionPrice)) / 1e8)}</span>
                          <span className="text-slate-300">{formatBase(BigInt(trade.quantity))} {market.base}</span>
                          <span className="ml-auto text-right text-slate-500">{formatAgo(trade.blockTimestamp) ?? `#${trade.blockNumber.toLocaleString("en-US")}`}</span>
                          <a href={`${arcTestnet.explorerUrl.replace(/\/$/, "")}/tx/${trade.transactionHash}`} target="_blank" rel="noreferrer" className="text-violet-200 hover:text-white" aria-label="View trade on Arc Explorer"><ExternalLink size={11} /></a>
                        </div>
                      ))}</div>}
                <p className="mt-3 text-[12px] leading-4 text-slate-500">Indexed from Arc <span className="font-mono">FillSettled</span> events; refreshed when the indexer sync runs. Not a real-time tape.</p>
              </>
            )}
            {activeTab === "history" && (
              <>
                <div className="mb-3 flex justify-end">
                  <span className="rounded-full border border-white/[0.08] px-2.5 py-1 text-[12px] text-slate-400">
                    {walletActivity?.indexedThroughBlock === null || walletActivity?.indexedThroughBlock === undefined ? "Indexer not synced" : `Through block ${walletActivity.indexedThroughBlock.toLocaleString("en-US")}`}
                  </span>
                </div>
                {!isConnected ? <p className="text-[13px] text-slate-500">Connect a wallet to view its indexed Perps activity.</p>
                  : activityUnavailable ? <p className="rounded-xl border border-amber-300/15 bg-amber-300/[0.04] px-3 py-3 text-[13px] text-amber-100/75">Activity history is temporarily unavailable. Contract state and explorer links remain the source of truth.</p>
                    : activityLoading && !walletActivity ? <p className="flex items-center gap-2 text-[13px] text-slate-500"><Loader2 size={13} className="animate-spin" /> Loading indexed events…</p>
                      : !walletActivity?.indexedThroughBlock ? <p className="rounded-xl border border-dashed border-white/[0.1] px-3 py-4 text-center text-[13px] leading-5 text-slate-500">No indexer checkpoint yet. History appears after the Arc indexer is configured and its sync job has run.</p>
                        : walletActivity.events.length === 0 ? <p className="rounded-xl border border-dashed border-white/[0.1] px-3 py-4 text-center text-[13px] text-slate-500">No Perps events for this wallet through block {walletActivity.indexedThroughBlock.toLocaleString("en-US")}.</p>
                          : <div className="divide-y divide-white/[0.06]">{walletActivity.events.map((entry) => <ActivityRow key={entry.id} entry={entry} wallet={connectedAddress} markets={PERP_V2_MARKETS} explorerUrl={arcTestnet.explorerUrl} />)}</div>}
              </>
            )}
            {activeTab === "liquidations" && (
              <PerpV2LiquidationPanel
                marketId={market.id}
                marketBase={market.base}
                oraclePriceE8={oracleTuple?.[0] ?? 0n}
                oracleFresh={oracleFresh}
                marketAcceptsRisk={Boolean(status?.enabled && !status.reduceOnly && !readiness?.globalReduceOnly)}
                initialMarginBps={status?.initialMarginBps ?? 0}
                maxPositionNotionalUsdc={status?.maxPositionNotionalUsdc ?? "0"}
                tradeFeeBps={status?.tradeFeeBps ?? 0}
                liquidationPenaltyBps={status?.liquidationPenaltyBps ?? 0}
                onSettled={async () => {
                  await Promise.all([bookRefresh(true), readinessRefresh(), collateralRead.refetch(), positionRead.refetch()]);
                }}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

type StatusDot = {good: boolean; label: string};
type StatusWarning = {tone: "amber" | "rose"; content: React.ReactNode};

/** Optimus-style panel eyebrow: mono uppercase label with a leading dash rule. */
function PanelLabel({children, tone = "orchid"}: {children: React.ReactNode; tone?: "orchid" | "amber"}) {
  const text = tone === "amber" ? "text-amber-200/90" : "text-orchid/90";
  const rule = tone === "amber" ? "bg-amber-200/40" : "bg-orchid/40";
  return (
    <p className={`flex items-center gap-2.5 font-mono text-[12px] uppercase tracking-[0.2em] ${text}`}>
      <span className={`h-px w-5 ${rule}`} />
      {children}
    </p>
  );
}

/** Hairline vertical rule separating ticker-bar stat groups on wide screens. */
function TickerDivider() {
  return <span aria-hidden className="hidden h-8 w-px shrink-0 bg-white/[0.06] lg:block" />;
}

function MarketSwitcher({markets, selectedId, readiness, onSelect}: {
  markets: typeof PERP_V2_MARKETS;
  selectedId: Hex;
  readiness: Readiness | null;
  onSelect(id: Hex): void;
}) {
  const [open, setOpen] = useState(false);
  const selected = markets.find((item) => item.id === selectedId) ?? markets[0];
  const enabledOf = (id: Hex) => Boolean(readiness?.markets.find((item) => item.id.toLowerCase() === id.toLowerCase())?.enabled);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((value) => !value)} className="flex items-center gap-2 rounded-xl border border-white/[0.1] bg-white/[0.03] px-3 py-2 hover:border-white/20 sm:hidden" aria-haspopup="listbox" aria-expanded={open}>
        <i className={`h-1.5 w-1.5 rounded-full ${enabledOf(selected.id) ? "bg-emerald-300" : "bg-slate-600"}`} />
        <span className="text-sm font-semibold text-white">{selected.base}</span>
        <ChevronDown size={14} className="text-slate-500" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-44 rounded-xl border border-white/[0.1] bg-[#0d0d16] p-1 shadow-[0_24px_70px_rgba(0,0,0,0.5)] sm:hidden" role="listbox">
          {markets.map((item) => (
            <button key={item.id} type="button" role="option" aria-selected={item.id === selectedId} onClick={() => {onSelect(item.id); setOpen(false);}} className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm ${item.id === selectedId ? "bg-violet-300/[0.12] text-white" : "text-slate-300 hover:bg-white/[0.04]"}`}>
              <span className="font-semibold">{item.base}</span>
              <i className={`h-1.5 w-1.5 rounded-full ${enabledOf(item.id) ? "bg-emerald-300" : "bg-slate-600"}`} />
            </button>
          ))}
        </div>
      )}
      <div className="hidden items-center gap-1 rounded-xl border border-white/[0.08] bg-black/20 p-1 sm:flex">
        {markets.map((item) => (
          <button key={item.id} type="button" onClick={() => onSelect(item.id)} aria-pressed={item.id === selectedId} className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-semibold transition ${item.id === selectedId ? "bg-violet-300/[0.14] text-white" : "text-slate-400 hover:text-white"}`}>
            <i className={`h-1.5 w-1.5 rounded-full ${enabledOf(item.id) ? "bg-emerald-300" : "bg-slate-600"}`} />
            {item.base}
          </button>
        ))}
      </div>
    </div>
  );
}

function StatusCluster({dots, warnings, onRefresh}: {dots: StatusDot[]; warnings: StatusWarning[]; onRefresh(): void}) {
  const [open, setOpen] = useState(false);
  const hasWarn = warnings.some((warning) => warning.tone === "amber");
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((value) => !value)} className="flex items-center gap-2 rounded-xl border border-white/[0.1] bg-white/[0.03] px-2.5 py-2 hover:border-white/20" aria-expanded={open} aria-label="System status and notices">
        <span className="flex items-center gap-1">
          {dots.map((dot) => <i key={dot.label} title={dot.label} className={`h-1.5 w-1.5 rounded-full ${dot.good ? "bg-emerald-300" : "bg-amber-300"}`} />)}
        </span>
        <Info size={13} className={hasWarn ? "text-amber-300" : "text-slate-500"} />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-[min(92vw,26rem)] space-y-2 rounded-xl border border-white/[0.1] bg-[#0d0d16] p-3 shadow-[0_24px_70px_rgba(0,0,0,0.5)]">
          <div className="flex items-center justify-between">
            <p className="text-[13px] font-semibold text-white">Status &amp; notices</p>
            <button type="button" onClick={onRefresh} className="rounded-lg p-1 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Refresh status"><RefreshCw size={14} /></button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {dots.map((dot) => (
              <span key={dot.label} className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2 py-1.5 text-[12px] text-slate-300">
                <i className={`h-1.5 w-1.5 rounded-full ${dot.good ? "bg-emerald-300" : "bg-amber-300"}`} />{dot.label}
              </span>
            ))}
          </div>
          {warnings.map((warning, index) => (
            <div key={index} className={`rounded-lg border px-3 py-2 text-[13px] leading-5 ${warning.tone === "rose" ? "border-rose-300/20 bg-rose-300/[0.05] text-rose-100/85" : "border-amber-300/20 bg-amber-300/[0.05] text-amber-100/90"}`}>
              {warning.content}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TickerStat({label, value, tone = "normal"}: {label: string; value: string; tone?: "normal" | "up" | "down"}) {
  const color = tone === "up" ? "text-emerald-300" : tone === "down" ? "text-rose-300" : "text-slate-200";
  return (
    <div className="flex flex-col">
      <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-500">{label}</span>
      <span className={`font-mono text-[13px] tabular-nums ${color}`}>{value}</span>
    </div>
  );
}

type LadderLevel = {price: number; sizeRaw: bigint; cumRaw: bigint};

function DepthLadder({bids, asks, markPrice, spread, onPriceClick}: {
  bids: OrderEntry[];
  asks: OrderEntry[];
  markPrice: number;
  spread: number | null;
  onPriceClick(price: string): void;
}) {
  const N = 9;
  const build = (entries: OrderEntry[]): LadderLevel[] => {
    const map = new Map<string, bigint>();
    for (const entry of entries) {
      const key = String(entry.order.limitPrice);
      map.set(key, (map.get(key) ?? 0n) + BigInt(entry.remaining));
    }
    let cum = 0n;
    const rows: LadderLevel[] = [];
    for (const [priceE8, sizeRaw] of map) {
      cum += sizeRaw;
      rows.push({price: Number(BigInt(priceE8)) / 1e8, sizeRaw, cumRaw: cum});
    }
    return rows.slice(0, N);
  };
  const bidRows = build(bids);
  const askRows = build(asks);
  const maxCum = [...bidRows, ...askRows].reduce((max, row) => (row.cumRaw > max ? row.cumRaw : max), 1n);
  const barPct = (cumRaw: bigint) => Math.min(100, Number((cumRaw * 10_000n) / maxCum) / 100);
  return (
    <div>
      <div className="mb-2 grid grid-cols-3 gap-2 px-2 font-mono text-[12px] uppercase tracking-[0.18em] text-slate-500">
        <span>Price</span><span className="text-right">Size</span><span className="text-right">Total</span>
      </div>
      <div className="space-y-0.5">
        {[...askRows].reverse().map((row) => <LadderRow key={`a-${row.price}`} side="sell" level={row} barPct={barPct(row.cumRaw)} onClick={onPriceClick} />)}
      </div>
      <div className="my-1.5 flex items-center justify-between rounded-md border border-violet-300/15 bg-violet-300/[0.06] px-2 py-1.5">
        <span className="font-mono text-sm font-semibold tabular-nums text-white">{markPrice > 0 ? usd(markPrice) : "—"}</span>
        <span className="text-[12px] text-slate-500">{spread !== null && spread >= 0 ? `spread ${usd(spread)}` : "spread —"}</span>
      </div>
      <div className="space-y-0.5">
        {bidRows.map((row) => <LadderRow key={`b-${row.price}`} side="buy" level={row} barPct={barPct(row.cumRaw)} onClick={onPriceClick} />)}
      </div>
    </div>
  );
}

function LadderRow({side, level, barPct, onClick}: {side: "buy" | "sell"; level: LadderLevel; barPct: number; onClick(price: string): void}) {
  const color = side === "buy" ? "text-emerald-300" : "text-rose-300";
  const bar = side === "buy" ? "bg-emerald-400/10" : "bg-rose-400/10";
  return (
    <button type="button" onClick={() => onClick(level.price.toFixed(2))} className="relative grid w-full grid-cols-3 items-center gap-2 overflow-hidden rounded-md px-2 py-1 text-left font-mono text-[12px] tabular-nums hover:bg-white/[0.03]" title={`Use ${usd(level.price)} as limit price`}>
      <motion.span aria-hidden className={`absolute inset-y-0 right-0 ${bar}`} initial={false} animate={{width: `${barPct}%`}} transition={{duration: 0.25}} />
      <span className={`relative ${color}`}>{level.price.toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
      <span className="relative text-right text-slate-300">{formatBase(level.sizeRaw)}</span>
      <span className="relative text-right text-slate-500">{formatBase(level.cumRaw)}</span>
    </button>
  );
}

function MatchProposalCard({match, base, disabled, busy, onSettle}: {match: MatchProposal; base: string; disabled: boolean; busy: boolean; onSettle(): void}) {
  return (
    <div className="rounded-2xl border border-emerald-300/20 bg-emerald-300/[0.045] p-3">
      <div className="flex items-start gap-2">
        <Activity className="mt-0.5 text-emerald-300" size={15} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-white">Crossing orders available</p>
          <p className="mt-1 text-[13px] leading-5 text-slate-400">{formatBase(BigInt(match.quantity))} {base} at {usd(Number(BigInt(match.executionPrice)) / 1e8).replace("$", "$ ")}. A wallet must submit the match onchain; the proposal itself is not a fill.</p>
        </div>
      </div>
      <button type="button" disabled={disabled} onClick={onSettle} className="action-button mt-3 min-h-10 w-full px-3 py-2 text-[13px]">{busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Submit and settle on Arc</button>
    </div>
  );
}

function TabStrip({active, onSelect, ordersCount}: {active: TabKey; onSelect(tab: TabKey): void; ordersCount: number}) {
  const tabs: {key: TabKey; label: string; badge?: number}[] = [
    {key: "positions", label: "Positions"},
    {key: "orders", label: "Open orders", badge: ordersCount},
    {key: "trades", label: "Recent trades"},
    {key: "history", label: "History"},
    {key: "liquidations", label: "Liquidations"}
  ];
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-white/[0.07] scrollbar-hide">
      {tabs.map((tab) => (
        <button key={tab.key} type="button" onClick={() => onSelect(tab.key)} aria-pressed={active === tab.key} className={`relative whitespace-nowrap px-3 py-2.5 font-mono text-[13px] uppercase tracking-[0.12em] transition ${active === tab.key ? "text-white" : "text-slate-500 hover:text-slate-300"}`}>
          {tab.label}{typeof tab.badge === "number" && tab.badge > 0 ? <span className="ml-1.5 rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[12px] text-slate-300">{tab.badge}</span> : null}
          {active === tab.key && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-orchid" />}
        </button>
      ))}
    </div>
  );
}

function ActivityRow({entry, wallet, markets, explorerUrl}: {
  entry: ActivityEntry;
  wallet: Address;
  markets: typeof PERP_V2_MARKETS;
  explorerUrl: string;
}) {
  const marketId = String(entry.args.marketId ?? "").toLowerCase();
  const market = markets.find((item) => item.id.toLowerCase() === marketId);
  const actorIsWallet = entry.actor?.toLowerCase() === wallet.toLowerCase();
  let title = entry.event;
  let amountPrefix = "";
  let detail = market?.base ?? "Arc Testnet";
  if (entry.event === "MarginDeposited") {
    title = "Margin deposited";
    amountPrefix = "+";
  } else if (entry.event === "MarginWithdrawn") {
    title = "Margin withdrawn";
    amountPrefix = "−";
  } else if (entry.event === "FillSettled") {
    const isBuy = entry.args.aIsBuy === actorIsWallet;
    title = `${isBuy ? "Buy" : "Sell"} fill`;
    detail = activityExecution(entry, market?.base ?? "Perp");
  } else if (entry.event === "LiquidationSettled") {
    title = actorIsWallet ? "Position liquidated" : "Liquidation executed";
    detail = activityExecution(entry, market?.base ?? "Perpetual market");
  }
  const amount = entry.amountUsdc === undefined ? null : `${amountPrefix}${entry.amountUsdc.toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 4})} USDC`;
  const feeLabel = entry.event === "LiquidationSettled" ? actorIsWallet ? "Penalty" : "Reward" : "Trading fee";
  const fee = entry.feeUsdc !== undefined && entry.feeUsdc > 0
    ? `${feeLabel}: ${entry.feeUsdc.toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 4})} USDC`
    : null;
  return <div className="flex flex-wrap items-center justify-between gap-3 py-3">
    <div className="min-w-0">
      <p className="text-[13px] font-medium text-slate-200">{title}<span className="ml-2 text-[12px] font-normal text-slate-500">{detail}</span></p>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-slate-500"><span>Block {entry.blockNumber.toLocaleString("en-US")}</span>{fee && <span>{fee}</span>}</p>
    </div>
    <div className="flex shrink-0 items-center gap-3">
      {amount && <span className="font-mono text-[13px] tabular-nums text-slate-300">{amount}</span>}
      <a href={`${explorerUrl.replace(/\/$/, "")}/tx/${entry.transactionHash}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] text-violet-200 hover:text-white" aria-label={`View ${title} transaction on Arc Explorer`}>
        Tx <ExternalLink size={11} />
      </a>
    </div>
  </div>;
}

function activityExecution(entry: ActivityEntry, symbol: string) {
  try {
    const quantity = BigInt(String(entry.args.quantity));
    const price = BigInt(String(entry.args.executionPrice));
    return `${formatBase(quantity)} ${symbol} @ ${usd(Number(price) / 1e8)}`;
  } catch {
    return symbol;
  }
}

function Field({label, value, onChange, suffix}: {label: string; value: string; onChange(value: string): void; suffix: string}) {
  return <label className="block"><span className="text-[12px] font-semibold uppercase tracking-wider text-slate-500">{label}</span><span className="mt-1.5 flex items-center rounded-xl border border-white/[0.1] bg-black/20 focus-within:border-violet-300/40"><input value={value} onChange={(event) => onChange(event.target.value)} inputMode="decimal" className="min-w-0 flex-1 bg-transparent px-3 py-2.5 font-mono text-sm text-white outline-none" /><span className="pr-3 text-[12px] text-slate-500">{suffix}</span></span></label>;
}

function PreviewRow({label, value}: {label: string; value: string}) {
  return <div className="flex justify-between gap-3"><span className="text-slate-500">{label}</span><span className="text-right font-mono tabular-nums text-slate-200">{value}</span></div>;
}

function AccountMetric({label, value, tone = "normal"}: {label: string; value: string; tone?: "normal" | "up" | "down"}) {
  return <div className="rounded-lg border border-white/[0.06] bg-white/[0.025] p-2.5"><p className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-500">{label}</p><p className={`mt-1 font-mono text-[13px] tabular-nums ${tone === "up" ? "text-emerald-200" : tone === "down" ? "text-rose-200" : "text-slate-200"}`}>{value}</p></div>;
}

function bigIntValue(value: unknown) {
  return typeof value === "bigint" ? value : 0n;
}

function parseUsdc(value: string) {
  try { return parseUnits(value || "0", 6); } catch { return 0n; }
}

function formatUsdc(value: bigint) {
  return Number(formatUnits(value, 6)).toLocaleString("en-US", {maximumFractionDigits: 4});
}

function formatSignedUsdc(value: bigint) {
  return `${value > 0n ? "+" : ""}${formatUsdc(value)}`;
}

function formatBase(value: bigint) {
  return Number(formatUnits(value, 10)).toLocaleString("en-US", {maximumFractionDigits: 8});
}

function usd(value: number) {
  return new Intl.NumberFormat("en-US", {style: "currency", currency: "USD", maximumFractionDigits: value < 1 ? 4 : 2}).format(value);
}

/** Compact currency for large aggregates (open interest, 24h volume): $1.2M, $940K. */
function usdCompact(value: number) {
  if (!Number.isFinite(value) || value === 0) return "$0";
  return new Intl.NumberFormat("en-US", {style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1}).format(value);
}

/** Funding rate (WAD per interval) as a signed percentage. Positive = longs pay shorts. */
function formatFundingRate(wad: string) {
  const pct = Number(wad) / 1e16;
  if (!Number.isFinite(pct)) return "—";
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(4)}%`;
}

/** Compact interval label, e.g. 8h, 1h, 30m, from seconds. */
function formatInterval(seconds: number) {
  if (!seconds) return "—";
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/** Countdown to a future unix-seconds target, from the live clock in ms. */
function formatCountdown(targetSeconds: number | null, nowMs: number) {
  if (targetSeconds === null || !Number.isFinite(targetSeconds)) return "—";
  const remaining = Math.max(0, targetSeconds - Math.floor(nowMs / 1000));
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const secs = remaining % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

/** Short relative time from a unix-seconds timestamp; null when no block timestamp was indexed. */
function formatAgo(timestampSeconds: number | null) {
  if (timestampSeconds === null || !Number.isFinite(timestampSeconds)) return null;
  const deltaSec = Math.max(0, Math.floor(Date.now() / 1000 - timestampSeconds));
  if (deltaSec < 60) return `${deltaSec}s`;
  if (deltaSec < 3_600) return `${Math.floor(deltaSec / 60)}m`;
  if (deltaSec < 86_400) return `${Math.floor(deltaSec / 3_600)}h`;
  return `${Math.floor(deltaSec / 86_400)}d`;
}

function ceilDiv(numerator: bigint, denominator: bigint) {
  return numerator === 0n ? 0n : (numerator + denominator - 1n) / denominator;
}

function abs(value: bigint) {
  return value < 0n ? -value : value;
}

function calculatePnl(quantity: bigint, entryValueRaw: bigint, markPriceE8: bigint) {
  const currentValueRaw = abs(quantity) * markPriceE8;
  const delta = quantity > 0n ? currentValueRaw - entryValueRaw : entryValueRaw - currentValueRaw;
  const scale = 1_000_000_000_000n;
  if (delta >= 0n) return delta / scale;
  return -((-delta + scale - 1n) / scale);
}

function decodeOrder(value: Record<string, unknown>): PerpV2Order {
  return {
    trader: String(value.trader) as Address,
    marketId: String(value.marketId) as Hex,
    isBuy: Boolean(value.isBuy),
    quantity: BigInt(String(value.quantity)),
    limitPrice: BigInt(String(value.limitPrice)),
    nonce: BigInt(String(value.nonce)),
    expiry: BigInt(String(value.expiry)),
    maxFeeBps: Number(value.maxFeeBps),
    reduceOnly: Boolean(value.reduceOnly)
  };
}
