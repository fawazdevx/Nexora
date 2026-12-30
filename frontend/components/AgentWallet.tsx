import {useEffect, useState} from "react";
import {Check, Copy, ExternalLink, RefreshCw} from "lucide-react";
import {useAccount} from "wagmi";
import toast from "react-hot-toast";
import {Result} from "@/components/ui";
import {apiPost} from "@/lib/api";
import {circleAgentWalletChainIds, preferredAgentChainId, savePreferredAgentChainId} from "@/lib/agent-chain-preferences";
import type {SnapshotAgent} from "@/lib/agents";
import {arcTestnet, shortAddress, supportedChains, switchToChain} from "@/lib/arc";
import {fundAgentWalletUsdc, readAgentChainBalances} from "@/lib/contracts";
import {userFacingPaymentError} from "@/lib/user-errors";

/** Every chain wallet an agent has; older agents only have the Arc wallet on the record itself. */
export function agentChainWallets(agent: SnapshotAgent) {
  return agent.chainWallets?.length
    ? agent.chainWallets
    : [{
      chainId: arcTestnet.id,
      chain: arcTestnet.name,
      circleBlockchain: "ARC-TESTNET",
      address: agent.address,
      circleWalletId: agent.circleWalletId ?? null,
      status: agent.circleWalletStatus,
      updatedAt: agent.createdAt
    }];
}

export function CopyButton({value, label}: {value: string; label: string}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      toast.error("Copying didn't work. Select the text and copy it instead.");
    }
  }
  return (
    <button type="button" onClick={copy} className="text-faint transition hover:text-fg" aria-label={copied ? `Copied ${label}` : `Copy ${label}`}>
      {copied ? <Check size={13} className="text-mint" aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
    </button>
  );
}

/** The agent's wallet on each chain, with a way to add the chains it is missing. */
export function AgentWalletList({agent, onChanged, canAddChains = true}: {agent: SnapshotAgent; onChanged?: () => void; canAddChains?: boolean}) {
  const wallets = agentChainWallets(agent);
  const [adding, setAdding] = useState(false);
  const missing = supportedChains.filter((chain) => (
    circleAgentWalletChainIds.includes(chain.id as typeof circleAgentWalletChainIds[number])
    && !wallets.some((wallet) => wallet.chainId === chain.id)
  ));

  async function addMissing() {
    setAdding(true);
    const toastId = toast.loading("Adding wallets on the missing chains…");
    try {
      const result = await apiPost<{added: Array<{chain: string}>; failed: Array<{chain: string; error: string}>}>(`/api/agents/${agent.id}/chain-wallets/backfill`, {operatorAddress: agent.operatorAddress});
      if (result.failed.length > 0) {
        toast.error(`Added ${result.added.length} wallet(s). ${result.failed.map((item) => `${item.chain}: ${item.error}`).join(" ")}`, {id: toastId});
      } else {
        toast.success(result.added.length ? `Added ${result.added.map((item) => item.chain).join(" and ")} wallets.` : "This agent already has a wallet on every enabled chain.", {id: toastId});
      }
      onChanged?.();
    } catch (error) {
      toast.error(userFacingPaymentError(error, "The wallets weren't added. Try again in a moment."), {id: toastId});
    } finally {
      setAdding(false);
    }
  }

  return (
    <div>
      <ul className="text-[14px]">
        {wallets.map((wallet) => {
          const chain = supportedChains.find((item) => item.id === wallet.chainId);
          return (
            <li key={wallet.chainId} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[rgb(var(--c-line)/0.07)] py-3 last:border-b-0">
              <span className="min-w-[140px] font-medium text-fg">{wallet.chain}</span>
              <span className="flex min-w-0 flex-1 items-center gap-2 font-mono text-[13px] text-soft">
                {wallet.address ? shortAddress(wallet.address) : "Address pending"}
                {wallet.address ? <CopyButton value={wallet.address} label={`${wallet.chain} wallet address`} /> : null}
                {wallet.address && chain ? (
                  <a href={`${chain.blockExplorers.default.url.replace(/\/$/, "")}/address/${wallet.address}`} target="_blank" rel="noreferrer" className="text-faint transition hover:text-fg" aria-label={`View the ${wallet.chain} wallet in the explorer`}>
                    <ExternalLink size={13} aria-hidden="true" />
                  </a>
                ) : null}
              </span>
              {wallet.address ? <Result kind="ok">Ready</Result> : <Result kind="wait">Setting up</Result>}
            </li>
          );
        })}
      </ul>
      {canAddChains && missing.length > 0 ? (
        <button type="button" onClick={() => void addMissing()} className="secondary-button mt-3 min-h-10" disabled={adding} aria-busy={adding || undefined}>
          {adding ? "Adding wallets…" : `Add ${missing.map((chain) => chain.name).join(" and ")} wallets`}
        </button>
      ) : null}
    </div>
  );
}

function formatNative(value: string) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  if (parsed === 0) return "0";
  if (parsed < 0.0001) return parsed.toFixed(8);
  return parsed.toFixed(4);
}

function formatUsdcBalance(value: string) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  if (parsed === 0) return "0.00";
  if (parsed < 0.01) return parsed.toFixed(6);
  return parsed.toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2});
}

/** Balance on the chosen chain, and sending USDC from your wallet to the agent. */
export function AgentFunding({agent}: {agent: SnapshotAgent}) {
  const {chain: connectedChain} = useAccount();
  const wallets = agentChainWallets(agent).filter((wallet) => Boolean(wallet.address));
  const [selectedChainId, setSelectedChainId] = useState(() => preferredAgentChainId(agent));
  const selectedWallet = wallets.find((wallet) => wallet.chainId === selectedChainId) ?? wallets[0];
  const selectedChain = supportedChains.find((chain) => chain.id === selectedWallet?.chainId);
  const [amount, setAmount] = useState("0.25");
  const [balances, setBalances] = useState<{usdc: string; native: string; nativeSymbol: string} | null>(null);
  const [checking, setChecking] = useState(false);
  const [funding, setFunding] = useState(false);
  const parsedAmount = Number(amount);
  const amountError = amount.trim() === "" ? "" : !Number.isFinite(parsedAmount) || parsedAmount <= 0 ? "Enter an amount above zero." : "";

  useEffect(() => {
    setSelectedChainId(preferredAgentChainId(agent));
  }, [agent]);

  useEffect(() => {
    if (!selectedWallet?.address) {
      setBalances(null);
      return;
    }
    let active = true;
    setChecking(true);
    readAgentChainBalances(selectedWallet.address, selectedWallet.chainId)
      .then((value) => {
        if (active) setBalances(value);
      })
      .catch(() => {
        if (active) setBalances(null);
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [selectedWallet?.address, selectedWallet?.chainId]);

  async function refreshBalance() {
    if (!selectedWallet?.address) return;
    setChecking(true);
    try {
      setBalances(await readAgentChainBalances(selectedWallet.address, selectedWallet.chainId));
    } catch (error) {
      toast.error(userFacingPaymentError(error, "The balance didn't load. Try again in a moment."));
    } finally {
      setChecking(false);
    }
  }

  async function fundAgent() {
    if (!selectedWallet?.address || !selectedChain) return;
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      toast.error("Enter a USDC amount above zero.");
      return;
    }
    setFunding(true);
    const toastId = toast.loading(`Sending ${amount} USDC to the agent…`);
    try {
      if (connectedChain?.id !== selectedWallet.chainId) {
        await switchToChain(selectedChain);
      }
      const result = await fundAgentWalletUsdc({
        agentAddress: selectedWallet.address,
        amountUsdc: amount,
        chainId: selectedWallet.chainId
      });
      await refreshBalance();
      toast.success(
        <span>
          Sent {amount} USDC.{" "}
          <a href={`${selectedChain.blockExplorers.default.url.replace(/\/$/, "")}/tx/${result.txHash}`} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">
            View transaction
          </a>
        </span>,
        {id: toastId}
      );
    } catch (error) {
      toast.error(userFacingPaymentError(error, "The USDC wasn't sent. Check your wallet balance and try again."), {id: toastId});
    } finally {
      setFunding(false);
    }
  }

  if (!selectedWallet) {
    return <p className="text-[14px] text-muted">The wallet is still being set up. You can add USDC once it has an address.</p>;
  }

  return (
    <div>
      <p className="flex items-baseline gap-3">
        <span className="text-[34px] font-medium leading-none tracking-[-0.04em] text-fg">{checking ? "…" : balances === null ? "--" : `$${formatUsdcBalance(balances.usdc)}`}</span>
        <span className="text-[14px] text-muted">USDC on {selectedWallet.chain}</span>
        <button type="button" onClick={() => void refreshBalance()} className="ml-auto text-faint transition hover:text-fg" aria-label="Refresh the balance" disabled={checking}>
          <RefreshCw size={14} aria-hidden="true" className={checking ? "animate-spin" : ""} />
        </button>
      </p>
      {balances && balances.nativeSymbol !== "USDC" ? (
        <p className={`mt-2 text-[13px] ${Number(balances.native) > 0 ? "text-muted" : "text-amber"}`}>
          Gas: {formatNative(balances.native)} {balances.nativeSymbol}
          {Number(balances.native) > 0 ? "" : ". Send test ETH before the agent calls contracts on this chain."}
        </p>
      ) : null}
      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        {wallets.length > 1 ? (
          <label className="block">
            <span className="text-[13px] font-medium text-muted">Chain</span>
            <select
              className="field mt-1.5"
              value={selectedWallet.chainId}
              onChange={(event) => {
                const chainId = Number(event.target.value);
                setSelectedChainId(chainId);
                savePreferredAgentChainId(agent, chainId);
              }}
            >
              {wallets.map((wallet) => <option key={wallet.chainId} value={wallet.chainId}>{wallet.chain}</option>)}
            </select>
          </label>
        ) : null}
        <label className={`block ${wallets.length > 1 ? "" : "sm:col-span-2"}`}>
          <span className="text-[13px] font-medium text-muted">Add USDC</span>
          <input
            className="field mt-1.5"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            placeholder="0.25"
            aria-invalid={amountError ? true : undefined}
            aria-describedby={amountError ? "fund-error" : undefined}
          />
        </label>
        <button type="button" onClick={() => void fundAgent()} className="action-button" disabled={funding || checking || Boolean(amountError)} aria-busy={funding || undefined}>
          {funding ? "Sending…" : "Send to agent"}
        </button>
      </div>
      {amountError ? <p id="fund-error" className="mt-2 text-[13px] text-magenta">{amountError}</p> : null}
    </div>
  );
}
