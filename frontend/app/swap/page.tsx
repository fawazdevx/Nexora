import {useEffect, useMemo, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {ArrowDownUp, Check, ChevronDown, ExternalLink, Loader2, RefreshCw} from "lucide-react";
import {formatUnits} from "viem";
import {useAccount} from "wagmi";
import {useConnectModal} from "@rainbow-me/rainbowkit";
import toast from "react-hot-toast";
import {Facts, PageTitle, PolicySteps, Result, Segmented, Skeleton, type Step} from "@/components/ui";
import {arcTestnet, shortAddress, switchToArc} from "@/lib/arc";
import {userFacingPaymentError} from "@/lib/user-errors";
import {apiPost} from "@/lib/api";
import {executePeachSwap, quotePeachSwap, type PeachSwapQuote} from "@/lib/peach";
import {
  executeSynthraSwap,
  executeXyloNetSwap,
  isXyloNetRouteSupported,
  quoteSynthraSwap,
  quoteXyloNetSwap,
  readSwapTokenBalance,
  type SynthraSwapQuote,
  type XyloNetSwapQuote,
  type XyloNetSwapToken,
  xylonetSwapTokens
} from "@/lib/contracts";

const tokens = Object.keys(xylonetSwapTokens) as XyloNetSwapToken[];
const venues = ["XyloNet", "Synthra", "Peach"] as const;
type Venue = typeof venues[number];
const swapFeeBps = Number(import.meta.env.VITE_SWAP_FEE_BPS ?? "0");
const swapFeeRecipient = import.meta.env.VITE_SWAP_FEE_RECIPIENT ?? "";
const explorer = arcTestnet.explorerUrl.replace(/\/$/, "");

const SLIPPAGE_PRESETS = [
  {value: "50", label: "0.5%"},
  {value: "100", label: "1%"},
  {value: "300", label: "3%"}
];

/** A route whose rate is this far from the middle of the others gets a warning. */
const RATE_WARNING = 0.1;

const TOKEN_META: Record<XyloNetSwapToken, {name: string; glyph: string; gradient: string}> = {
  USDC: {name: "USD Coin", glyph: "$", gradient: "from-[#2775ca] to-[#1b5fa6]"},
  EURC: {name: "Euro Coin", glyph: "€", gradient: "from-[#2f6bff] to-[#4453d6]"},
  USYC: {name: "US Yield Coin", glyph: "%", gradient: "from-mint to-emerald-500"}
};

type AggregatorQuote = XyloNetSwapQuote | SynthraSwapQuote | PeachSwapQuote;
type SwapStep = "idle" | "approve" | "swap" | "confirmed";
type RouteRow = {venue: Venue; quote?: AggregatorQuote; reason: string};

function routeSupportsNexoraFee(quote: AggregatorQuote) {
  return (quote as AggregatorQuote & {supportsNexoraFee?: boolean}).supportsNexoraFee === true;
}

function txToast(title: string, hash: string) {
  return (
    <span>
      {title}.{" "}
      <a href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer" className="font-medium text-violet-text underline-offset-2 hover:underline">
        View transaction
      </a>
    </span>
  );
}

export default function SwapPage() {
  const {address, chain, isConnected} = useAccount();
  const {openConnectModal} = useConnectModal();
  const [amount, setAmount] = useState("1");
  const [tokenIn, setTokenIn] = useState<XyloNetSwapToken>("USDC");
  const [tokenOut, setTokenOut] = useState<XyloNetSwapToken>("EURC");
  const [slippageBps, setSlippageBps] = useState("100");
  const [rows, setRows] = useState<RouteRow[]>([]);
  const [chosen, setChosen] = useState<Venue | null>(null);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [balance, setBalance] = useState<{token: XyloNetSwapToken; formatted: string} | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [swapStep, setSwapStep] = useState<SwapStep>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const quoteRequestId = useRef(0);

  const onArc = chain?.id === arcTestnet.id;
  const amountNumber = Number(amount);
  const live = rows.filter((row): row is RouteRow & {quote: AggregatorQuote} => Boolean(row.quote));
  const best = live[0]?.quote ?? null;
  const quote = (chosen && live.find((row) => row.venue === chosen)?.quote) || best;
  const minReceived = useMemo(() => {
    if (!quote) return "0";
    const minRaw = quote.amountOutRaw * BigInt(10_000 - Number(slippageBps)) / 10_000n;
    return formatUnits(minRaw, xylonetSwapTokens[quote.tokenOut].decimals);
  }, [quote, slippageBps]);
  const rateOf = (item: AggregatorQuote) => Number(item.amountOut) / Number(item.amountIn);
  const middleRate = useMemo(() => {
    const rates = live.map((row) => rateOf(row.quote)).filter(Number.isFinite).sort((a, b) => a - b);
    return rates.length >= 2 ? rates[Math.floor((rates.length - 1) / 2)] : null;
  }, [live]);
  const farFromOthers = (item: AggregatorQuote) => middleRate !== null && Math.abs(rateOf(item) / middleRate - 1) > RATE_WARNING;
  const balanceNumber = Number(balance?.formatted ?? "0");
  const feeConfigured = Number.isFinite(swapFeeBps) && swapFeeBps > 0 && Boolean(swapFeeRecipient);
  const feeCollectible = feeConfigured && Boolean(quote && routeSupportsNexoraFee(quote));
  const feeUnavailable = feeConfigured && Boolean(quote) && !feeCollectible;
  const feeAmount = feeCollectible && Number.isFinite(amountNumber) ? amountNumber * swapFeeBps / 10_000 : 0;
  const customSlippage = !SLIPPAGE_PRESETS.some((preset) => preset.value === slippageBps);

  function resetQuote() {
    setRows([]);
    setChosen(null);
    setTxHash(null);
    setSwapStep("idle");
  }

  useEffect(() => {
    const requestId = ++quoteRequestId.current;
    setTxHash(null);
    if (!isConnected || !onArc || !Number.isFinite(amountNumber) || amountNumber <= 0 || tokenIn === tokenOut) {
      setRows([]);
      setStatus("");
      setLoading(false);
      return;
    }
    setLoading(true);
    setStatus("");
    const timeout = window.setTimeout(() => void refreshQuote(requestId), 450);
    return () => window.clearTimeout(timeout);
  }, [address, amount, amountNumber, isConnected, onArc, tokenIn, tokenOut]);

  useEffect(() => {
    let cancelled = false;
    if (!address || !onArc) {
      setBalance(null);
      return;
    }
    setBalanceLoading(true);
    void readSwapTokenBalance({owner: address, token: tokenIn})
      .then((result) => {
        if (!cancelled) setBalance({token: result.token, formatted: trimTokenAmount(result.formatted)});
      })
      .catch(() => {
        if (!cancelled) setBalance(null);
      })
      .finally(() => {
        if (!cancelled) setBalanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [address, onArc, tokenIn, txHash]);

  function updateTokenIn(value: XyloNetSwapToken) {
    if (value === tokenOut) setTokenOut(tokenIn);
    setTokenIn(value);
    resetQuote();
  }

  function updateTokenOut(value: XyloNetSwapToken) {
    if (value === tokenIn) setTokenIn(tokenOut);
    setTokenOut(value);
    resetQuote();
  }

  function flipPair() {
    setTokenIn(tokenOut);
    setTokenOut(tokenIn);
    resetQuote();
  }

  async function refreshQuote(requestId = ++quoteRequestId.current) {
    setStatus("");
    setLoading(true);
    const settled = await Promise.allSettled<AggregatorQuote>([
      isXyloNetRouteSupported(tokenIn, tokenOut)
        ? quoteXyloNetSwap({tokenIn, tokenOut, amountIn: amount})
        : Promise.reject(new Error("not offered")),
      quoteSynthraSwap({tokenIn, tokenOut, amountIn: amount}),
      // Peach quotes are tied to the wallet that will swap.
      address
        ? quotePeachSwap({tokenIn, tokenOut, amountIn: amount, executor: address, slippageBps: Number(slippageBps)})
        : Promise.reject(new Error("Connect a wallet"))
    ]);
    if (requestId !== quoteRequestId.current) return;

    const next: RouteRow[] = venues.map((venue, index) => {
      const result = settled[index];
      return result.status === "fulfilled"
        ? {venue, quote: result.value, reason: routeDetail(result.value)}
        : {venue, reason: noRouteReason(venue, result.reason, tokenIn, tokenOut)};
    });
    // Best price first, then routes without a quote.
    next.sort((a, b) => {
      if (a.quote && b.quote) return a.quote.amountOutRaw > b.quote.amountOutRaw ? -1 : a.quote.amountOutRaw < b.quote.amountOutRaw ? 1 : 0;
      return a.quote ? -1 : b.quote ? 1 : 0;
    });
    setRows(next);
    setChosen((current) => (current && next.some((row) => row.venue === current && row.quote) ? current : null));
    if (!next.some((row) => row.quote)) setStatus(`No route has a live quote for ${amount} ${tokenIn} to ${tokenOut}. Try a smaller amount.`);
    setLoading(false);
  }

  async function swap() {
    if (!quote) return;
    setExecuting(true);
    setSwapStep("approve");
    setTxHash(null);
    const toastId = toast.loading("Approve if asked, then confirm the swap in your wallet…");
    const onStep = (step: "approving" | "swapping") => setSwapStep(step === "approving" ? "approve" : "swap");
    try {
      const slippage = Number(slippageBps);
      const result = quote.venue === "XyloNet"
        ? await executeXyloNetSwap({quote, slippageBps: slippage, onStep})
        : quote.venue === "Synthra"
          ? await executeSynthraSwap({quote, slippageBps: slippage, onStep})
          : await executePeachSwap({quote, slippageBps: slippage, onStep});
      setTxHash(result.swapHash);
      setSwapStep("confirmed");
      // Counts toward Nexora's public swap volume once the backend verifies it onchain.
      if (address) void apiPost("/api/swaps", {txHash: result.swapHash, wallet: address}).catch(() => undefined);
      toast.success(txToast(`Swap sent through ${quote.venue}`, result.swapHash), {id: toastId});
    } catch (error) {
      setSwapStep("idle");
      toast.error(userFacingPaymentError(error, "The swap didn't go through. Check your balance and the route, then try again."), {id: toastId});
    } finally {
      setExecuting(false);
    }
  }

  function setAmountFromBalance(multiplier: number) {
    if (!balance || !Number.isFinite(balanceNumber) || balanceNumber <= 0) return;
    setAmount(trimTokenAmount(String(balanceNumber * multiplier)));
    resetQuote();
  }

  const action = !isConnected
    ? {label: "Connect wallet", onClick: () => openConnectModal?.(), disabled: false}
    : !onArc
      ? {label: `Switch to ${arcTestnet.name}`, onClick: () => void switchToArc(), disabled: false}
      : executing
        ? {label: swapStep === "approve" ? "Waiting for approval…" : "Waiting for the swap…", onClick: () => undefined, disabled: true}
        : loading
          ? {label: "Finding routes…", onClick: () => undefined, disabled: true}
          : !Number.isFinite(amountNumber) || amountNumber <= 0
            ? {label: "Enter an amount", onClick: () => undefined, disabled: true}
            : quote
              ? {label: `Swap through ${quote.venue}`, onClick: () => void swap(), disabled: false}
              : {label: "No route for this pair", onClick: () => undefined, disabled: true};

  const steps: Step[] = [
    {kind: swapStep === "approve" ? "wait" : "done", label: `Approve ${tokenIn}`, detail: "Skipped when the router can already spend it."},
    {kind: swapStep === "swap" ? "wait" : swapStep === "confirmed" ? "done" : "go", label: "Swap", detail: quote ? `Through ${quote.venue}` : undefined},
    {kind: txHash ? "done" : "go", label: "Sent", detail: txHash ? "Your wallet sent the swap to the network." : undefined}
  ];

  return (
    <div>
      <PageTitle
        title="Swap"
        sub={`Compare live routes on ${arcTestnet.name}, then swap from your own wallet. Nexora never holds your tokens.`}
      />

      <div className="mt-8 flex flex-wrap items-start gap-x-10 gap-y-8">
        <section aria-label="Swap" className="panel w-full min-w-0 flex-[1_1_400px] lg:max-w-[470px]">
          <AmountField
            label="You pay"
            token={tokenIn}
            onTokenChange={updateTokenIn}
            aside={isConnected && onArc ? (
              <span className="flex items-center gap-3 text-[13px] text-muted">
                <span>Balance {balanceLoading ? "…" : balance?.token === tokenIn ? balance.formatted : "0"}</span>
                <button type="button" className="text-link" onClick={() => setAmountFromBalance(0.5)}>Half</button>
                <button type="button" className="text-link" onClick={() => setAmountFromBalance(1)}>Max</button>
              </span>
            ) : null}
          >
            <input
              className="w-full min-w-0 bg-transparent text-[32px] font-medium tracking-[-0.03em] text-fg outline-none placeholder:text-faint"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value.replace(",", "."));
                resetQuote();
              }}
              inputMode="decimal"
              aria-label={`Amount of ${tokenIn} to pay`}
              placeholder="0"
            />
          </AmountField>

          <div className="relative z-10 -my-3 flex justify-center">
            <button
              type="button"
              onClick={flipPair}
              aria-label={`Swap ${tokenOut} for ${tokenIn} instead`}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-raised text-soft shadow-[0_0_0_4px_rgb(var(--c-panel)),inset_0_0_0_1px_rgb(var(--c-line)/0.14)] transition-colors hover:text-fg"
            >
              <ArrowDownUp size={16} aria-hidden="true" />
            </button>
          </div>

          <AmountField label="You receive" token={tokenOut} onTokenChange={updateTokenOut}>
            {loading ? (
              <Skeleton className="h-10 w-36" />
            ) : (
              <output className={`block truncate text-[32px] font-medium tracking-[-0.03em] ${quote ? "text-fg" : "text-faint"}`} aria-live="polite">
                {quote ? trimTokenAmount(quote.amountOut) : "0"}
              </output>
            )}
          </AmountField>

          <div className="mt-3 flex min-h-6 items-center justify-between gap-3 text-[13px] text-muted">
            <span>{quote ? `1 ${tokenIn} = ${trimTokenAmount(String(rateOf(quote)))} ${tokenOut}` : ""}</span>
            {isConnected && onArc ? (
              <button type="button" className="flex items-center gap-1.5 text-link" onClick={() => void refreshQuote()} disabled={loading}>
                <RefreshCw size={13} aria-hidden="true" className={loading ? "animate-spin" : ""} />
                Refresh
              </button>
            ) : null}
          </div>

          <div className="mt-5">
            <span className="text-[14px] font-medium text-soft">Max slippage</span>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <Segmented
                label="Max slippage"
                value={customSlippage ? "custom" : slippageBps}
                onChange={(value) => { if (value !== "custom") setSlippageBps(value); }}
                options={SLIPPAGE_PRESETS}
              />
              <label className="relative">
                <span className="sr-only">Custom slippage in percent</span>
                <input
                  className={`field h-11 w-[92px] pr-7 text-right ${customSlippage ? "shadow-[inset_0_0_0_1px_rgb(var(--c-violet)/0.6)]" : ""}`}
                  inputMode="decimal"
                  value={(Number(slippageBps) / 100).toString()}
                  onChange={(event) => setSlippageBps(String(Math.min(5000, Math.max(0, Math.round((Number(event.target.value) || 0) * 100)))))}
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[14px] text-muted">%</span>
              </label>
            </div>
          </div>

          <button type="button" className="action-button mt-6 min-h-12 w-full" onClick={action.onClick} disabled={action.disabled} aria-busy={executing || loading || undefined}>
            {executing ? <Loader2 size={17} className="animate-spin" aria-hidden="true" /> : null}
            {action.label}
          </button>
          {status ? <p role="status" className="mt-3 text-[13px] text-muted">{status}</p> : null}

          {quote ? (
            <Facts
              className="mt-5"
              items={[
                {label: "You receive at least", value: `${trimTokenAmount(minReceived)} ${quote.tokenOut}`},
                {label: "Route", value: <span className="block text-right">{quote.venue}<span className="block text-[13px] text-muted">{routeDetail(quote)}</span></span>},
                {label: "Router", value: <a className="text-link inline-flex items-center gap-1 font-mono text-[13px]" href={`${explorer}/address/${quote.router}`} target="_blank" rel="noreferrer">{shortAddress(quote.router)}<ExternalLink size={12} aria-hidden="true" /></a>},
                ...(feeCollectible ? [{label: "Nexora fee", value: `${feeAmount.toFixed(6)} ${tokenIn}`}] : [])
              ]}
            />
          ) : null}
          {feeUnavailable ? <p className="mt-2 text-[13px] text-faint">This route has no verified way to pay Nexora's swap fee, so no fee is charged.</p> : null}

          {executing || swapStep === "confirmed" ? (
            <div className="mt-6">
              <PolicySteps steps={steps} />
              {txHash ? (
                <a className="text-link mt-3 inline-flex items-center gap-1 text-[14px]" href={`${explorer}/tx/${txHash}`} target="_blank" rel="noreferrer">
                  View transaction <ExternalLink size={13} aria-hidden="true" />
                </a>
              ) : null}
            </div>
          ) : null}
        </section>

        <section aria-labelledby="routes-title" className="min-w-0 flex-[999_1_420px]">
          <h2 id="routes-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Routes</h2>
          <p className="mt-1 text-[14px] text-muted">Best price first. Choose another route to swap through it instead.</p>

          {!isConnected || !onArc ? (
            <p className="mt-6 text-[14px] text-muted">
              {!isConnected ? "Connect your wallet to compare live routes." : `Switch to ${arcTestnet.name} to compare live routes.`}
            </p>
          ) : loading ? (
            <div className="mt-4 space-y-2" role="status" aria-label="Finding routes">
              {venues.map((venue) => <Skeleton key={venue} className="h-[68px] w-full" />)}
            </div>
          ) : rows.length === 0 ? (
            <p className="mt-6 text-[14px] text-muted">Enter an amount to compare routes.</p>
          ) : (
            <div role="radiogroup" aria-label="Route to swap through" className="mt-4 space-y-2">
              {rows.map((row) => {
                const selected = Boolean(row.quote && quote?.venue === row.venue);
                const isBest = Boolean(row.quote && best?.venue === row.venue);
                const warn = row.quote ? farFromOthers(row.quote) : false;
                return (
                  <button
                    key={row.venue}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={!row.quote || executing}
                    onClick={() => setChosen(row.venue)}
                    className={`flex w-full items-center gap-4 rounded-[14px] px-4 py-3.5 text-left transition-colors ${
                      selected
                        ? "bg-[rgb(var(--c-violet)/0.14)] shadow-[inset_0_0_0_1px_rgb(var(--c-violet)/0.55)]"
                        : row.quote
                          ? "bg-panel shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.08)] hover:bg-raised"
                          : "cursor-default bg-transparent shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.06)]"
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[15px] font-medium ${row.quote ? "text-fg" : "text-muted"}`}>{row.venue}</span>
                      <span className="block text-[13px] text-muted">{row.reason}</span>
                      {warn ? <span className="mt-0.5 block text-[13px] text-amber">Rate is far from the other routes. Testnet pools can be thin.</span> : null}
                    </span>
                    {row.quote ? (
                      <span className="shrink-0 text-right">
                        <span className="block text-[16px] font-medium tabular-nums text-fg">{trimTokenAmount(row.quote.amountOut)} {row.quote.tokenOut}</span>
                        <span className="block text-[13px]">
                          {isBest ? <Result kind="ok">Best price</Result> : selected ? <Result kind="go">Selected</Result> : <span className="text-faint">Live</span>}
                        </span>
                      </span>
                    ) : (
                      <Result kind="off" className="shrink-0 text-[13px]">No route</Result>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <p className="mt-4 text-[13px] text-faint">Testnet pools are small, so prices here can be far from real exchange rates.</p>
        </section>
      </div>
    </div>
  );
}

function routeDetail(quote: AggregatorQuote) {
  if (quote.venue === "XyloNet") return `Pool ${shortAddress(quote.pool)}`;
  if (quote.venue === "Synthra") return `${quote.feeTier / 10_000}% fee pool`;
  return `${quote.hops} pool${quote.hops === 1 ? "" : "s"} via the Peach aggregator`;
}

/** Why a route has no quote, in words a person can act on. */
function noRouteReason(venue: Venue, error: unknown, tokenIn: XyloNetSwapToken, tokenOut: XyloNetSwapToken) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (venue === "XyloNet" && message === "not offered") return `No ${tokenIn} to ${tokenOut} pool.`;
  if (/not available on Synthra/i.test(message)) return `Synthra only routes USDC to EURC here.`;
  if (/liquidity|sub_graph|no live|no route/i.test(message)) return "Not enough liquidity for this amount.";
  if (/router mismatch|unexpected router/i.test(message)) return "Quote was for an unconfirmed router, so it was refused.";
  if (/fetch|network|timeout|failed to/i.test(message)) return "The quote service didn't answer. Refresh to try again.";
  return "No live quote right now.";
}

function TokenBadge({token, size = 24}: {token: XyloNetSwapToken; size?: number}) {
  const meta = TOKEN_META[token];
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${meta.gradient} font-bold text-[#fff]`}
      style={{width: size, height: size, fontSize: size * 0.5}}
      aria-hidden="true"
    >
      {meta.glyph}
    </span>
  );
}

function AmountField({label, token, onTokenChange, aside, children}: {
  label: string;
  token: XyloNetSwapToken;
  onTokenChange: (value: XyloNetSwapToken) => void;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-[16px] bg-ground px-4 pb-4 pt-3 shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.08)] focus-within:shadow-[inset_0_0_0_1px_rgb(var(--c-violet)/0.5)]">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-3">
        <span className="text-[14px] font-medium text-soft">{label}</span>
        {aside}
      </div>
      <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="min-w-0">{children}</div>
        <TokenPicker value={token} onChange={onTokenChange} label={label} />
      </div>
    </div>
  );
}

function TokenPicker({value, onChange, label}: {value: XyloNetSwapToken; onChange: (value: XyloNetSwapToken) => void; label: string}) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{top: number; left: number} | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const MENU_WIDTH = 224;

  function place() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.min(Math.max(8, rect.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8);
    setCoords({top: rect.bottom + 8, left});
  }

  useEffect(() => {
    if (!open) return;
    function onDown(event: MouseEvent) {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    const close = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  return (
    <div className="shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label} token: ${value}`}
        onClick={() => {
          if (!open) place();
          setOpen((current) => !current);
        }}
        className="flex h-11 items-center gap-2 rounded-full bg-raised pl-1.5 pr-3 shadow-[inset_0_0_0_1px_rgb(var(--c-line)/0.12)] transition-colors hover:bg-[rgb(var(--c-select))]"
      >
        <TokenBadge token={value} size={28} />
        <span className="text-[15px] font-medium text-fg">{value}</span>
        <ChevronDown size={15} aria-hidden="true" className={`text-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && coords
        ? createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={`${label} token`}
            style={{top: coords.top, left: coords.left, width: MENU_WIDTH}}
            className="fixed z-[80] rounded-[14px] bg-menu p-1.5 shadow-[0_24px_60px_rgb(0_0_0/0.35),inset_0_0_0_1px_rgb(var(--c-line)/0.12)]"
          >
            {tokens.map((token) => {
              const active = token === value;
              return (
                <button
                  key={token}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChange(token);
                    setOpen(false);
                    buttonRef.current?.focus();
                  }}
                  className={`flex w-full items-center gap-3 rounded-[10px] px-2.5 py-2 text-left ${active ? "bg-[rgb(var(--c-violet)/0.16)]" : "hover:bg-[rgb(var(--c-line)/0.06)]"}`}
                >
                  <TokenBadge token={token} size={30} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-medium text-fg">{token}</span>
                    <span className="block truncate text-[13px] text-muted">{TOKEN_META[token].name}</span>
                  </span>
                  {active ? <Check size={15} aria-hidden="true" className="text-mint" /> : null}
                </button>
              );
            })}
          </div>,
          document.body
        )
        : null}
    </div>
  );
}

function trimTokenAmount(value: string) {
  if (!value.includes(".")) return value;
  return value.replace(/(\.\d{1,6})\d+$/, "$1").replace(/\.?0+$/, "");
}
