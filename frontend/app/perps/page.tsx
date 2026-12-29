import {useCallback, useEffect, useMemo, useState} from "react";
import {Bot, ExternalLink, Loader2, LineChart, Wallet} from "lucide-react";
import toast from "react-hot-toast";
import {useAccount} from "wagmi";
import {AgentPicker} from "@/components/AgentPicker";
import {AgentPerpsOrdersPanel} from "@/components/AgentPerpsOrdersPanel";
import {AgentPerpsPolicyPanel} from "@/components/AgentPerpsPolicyPanel";
import {EmptyState} from "@/components/EmptyState";
import {PageHeader} from "@/components/PageHeader";
import {useAppSnapshot} from "@/hooks/useAppSnapshot";
import {currentSessionToken} from "@/lib/auth-session";
import {fetchAgentPerps, type AgentPerpsStatus} from "@/lib/perps-agent";
import {navigateTo} from "@/lib/router";
import {userFacingPaymentError} from "@/lib/user-errors";

// Agent perps: policy-controlled trading on Extended. Pick an agent, set its
// trading policy, check and approve orders, and hand approved orders to the
// operator's signer. No chart: the agent trades; the operator sets the rules.
// Design: docs/perps-agent-trading.md.

/** Standalone at /perps, or embedded as the Perps tab of one agent when `agentId` is given. */
export default function PerpsPage({agentId}: {agentId?: string} = {}) {
  const {address, isConnected} = useAccount();
  const snapshot = useAppSnapshot();
  const agents = useMemo(
    () => (snapshot.data?.agents ?? []).filter((agent) => agent.walletKind !== "external_eoa" && (!address || agent.operatorAddress.toLowerCase() === address.toLowerCase())),
    [snapshot.data?.agents, address]
  );
  const [pickedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get("agent") ?? "");
  const selectedId = agentId ?? pickedId;
  const selected = agents.find((agent) => agent.id === selectedId) ?? agents[0];
  const [status, setStatus] = useState<AgentPerpsStatus | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!selected) return;
    setLoading(true);
    try {
      setStatus(await fetchAgentPerps(selected.id, selected.operatorAddress));
    } catch (error) {
      toast.error(userFacingPaymentError(error, "Could not load the agent's trading policy."));
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => {
    setStatus(null);
    // Load without a signature prompt only when a session already exists.
    if (selected && currentSessionToken()) void load();
  }, [selected?.id, load]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={agentId ? "space-y-5" : "space-y-5 pb-28"}>
      {agentId ? null : <PageHeader
        kicker="Agent perps"
        title="Policy-controlled trading on Extended"
        description="Your Nexora agents trade perpetuals on Extended within the limits you set. You approve what needs approving; your own signer holds the trading keys and places the orders."
        action={
          <a className="secondary-button" href="https://docs.extended.exchange/" target="_blank" rel="noreferrer">
            <ExternalLink size={16} /> Extended docs
          </a>
        }
      />}

      {!isConnected ? (
        <EmptyState icon={<Wallet size={26} />} title="Connect your wallet" copy="Connect the operator wallet of your agents to manage their trading on Extended." />
      ) : snapshot.isLoading ? (
        <div className="shimmer h-40 rounded-xl" />
      ) : agents.length === 0 ? (
        <EmptyState
          icon={<Bot size={26} />}
          title="No agents yet"
          copy="Create an agent wallet first, then give it a trading policy here."
          action={<button type="button" className="action-button" onClick={() => navigateTo("/agents")}>Go to agents</button>}
        />
      ) : (
        <>
          <section className="panel">
            <p className="section-kicker">{agentId ? "Trading on Extended" : "Agent"}</p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {agentId ? (
                <p className="min-w-[260px] flex-1 text-[14px] text-muted">This agent trades perpetuals on Extended within the limits below. Your own signer holds the trading keys.</p>
              ) : (
                <div className="min-w-[260px] flex-1">
                  <AgentPicker agents={agents} value={selected} onChange={setSelectedId} />
                </div>
              )}
              {!status ? (
                <button type="button" className="secondary-button" disabled={loading} onClick={() => void load()}>
                  {loading ? <Loader2 size={16} className="animate-spin" /> : <LineChart size={16} />}
                  Show trading controls
                </button>
              ) : null}
            </div>
            <p className="mt-3 text-[13px] leading-5 text-faint">
              Testnet first: Extended's testnet runs on Starknet Sepolia and is funded from its faucet. Funding from an agent's Circle wallet is not implemented yet (docs/perps-agent-funding.md).
            </p>
          </section>

          {status && selected ? (
            <>
              {!status.config.signerConfigured ? (
                <p className="rounded-md border border-amber/25 bg-amber/10 px-3 py-2.5 text-sm text-amber">
                  The perps signer is not configured on this Nexora deployment (NEXORA_PERPS_SIGNER_SECRET), so approved orders cannot be sent to Extended yet.
                </p>
              ) : null}
              <AgentPerpsPolicyPanel
                agentId={selected.id}
                operatorAddress={selected.operatorAddress}
                policy={status.policy}
                config={status.config}
                onChange={load}
              />
              {status.policy ? (
                <AgentPerpsOrdersPanel
                  key={selected.id}
                  agentId={selected.id}
                  operatorAddress={selected.operatorAddress}
                  policy={status.policy}
                  config={status.config}
                  orders={status.orders}
                  dailyUsedUsd={status.usage.dailyUsedUsd}
                  onChange={load}
                />
              ) : null}
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
