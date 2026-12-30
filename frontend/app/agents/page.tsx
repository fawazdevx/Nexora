import {useEffect, useRef, useState} from "react";
import {useAccount} from "wagmi";
import {useConnectModal} from "@rainbow-me/rainbowkit";
import toast from "react-hot-toast";
import {AgentAvatar} from "@/components/AgentAvatar";
import {PlanSubscriptionCard} from "@/components/PlanSubscriptionCard";
import {Empty, ErrorBanner, PageTitle, Result, Segmented, Skeleton, SpendMeter, usdc} from "@/components/ui";
import {useAppSnapshot} from "@/hooks/useAppSnapshot";
import {useArcName} from "@/hooks/useArcName";
import {agentHasWallet, agentHref, agentName, isExternalWallet, managedAgents, operatorWallets, spentToday, waitingForYou} from "@/lib/agents";
import {RiskAlertsPanel} from "@/components/RiskAlertsPanel";
import {apiPost} from "@/lib/api";
import {shortAddress} from "@/lib/arc";
import {navigateTo} from "@/lib/router";
import {timeAgo} from "@/lib/time";
import {userFacingPaymentError} from "@/lib/user-errors";

type Filter = "all" | "active" | "paused";

/** Agents: every agent wallet with today's spend, and creating a new one. */
export default function AgentsPage() {
  const {address, isConnected} = useAccount();
  const {openConnectModal} = useConnectModal();
  const snapshot = useAppSnapshot();
  const agents = managedAgents(snapshot.data);
  const externalWallets = operatorWallets(snapshot.data, address).filter(isExternalWallet);
  const alertCount = snapshot.data?.riskAlerts?.length ?? 0;
  const payments = snapshot.data?.payments ?? [];
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [drawer, setDrawer] = useState(false);
  const ownAgents = agents.filter((agent) => agent.operatorAddress.toLowerCase() === address?.toLowerCase());

  const counts = {all: agents.length, active: agents.filter((agent) => agent.policy.active).length, paused: agents.filter((agent) => !agent.policy.active).length};
  const q = query.trim().toLowerCase();
  const visible = agents.filter((agent) =>
    (filter === "all" || (filter === "active") === agent.policy.active)
    && (!q || agentName(agent).toLowerCase().includes(q) || (agent.address ?? "").toLowerCase().includes(q))
  );

  const createAction = !isConnected ? (
    <button type="button" className="action-button" onClick={() => openConnectModal?.()}>Connect wallet</button>
  ) : (
    <button type="button" className="action-button" onClick={() => setDrawer(true)}>Create agent</button>
  );

  return (
    <div>
      <PageTitle
        title="Agents"
        sub="Each agent has its own USDC wallet and a policy that every payment is checked against."
        actions={agents.length > 0 ? createAction : null}
      />

      {snapshot.isError ? (
        <ErrorBanner className="mt-6" title="Agents didn't load." text="Your agents keep their limits while this is down. Try again in a moment." onRetry={() => snapshot.refetch()} />
      ) : null}

      {snapshot.isLoading ? (
        <div className="mt-8 space-y-3" role="status" aria-label="Loading agents">
          {[0, 1, 2].map((index) => <Skeleton key={index} className="h-14 w-full" />)}
        </div>
      ) : !isConnected ? (
        <Empty className="mt-8" title="Connect your wallet" text="Your wallet is the operator of your agents. Connect it to see and create them." action={createAction} />
      ) : agents.length === 0 ? (
        <Empty className="mt-8" title="No agents yet" text="Create an agent to give it a USDC wallet and starter limits. You can change the limits any time." action={createAction} />
      ) : (
        <>
          {alertCount > 0 ? (
            <div className="mt-8">
              <RiskAlertsPanel compact onSelectAgent={(agentId) => { if (agentId) navigateTo(agentHref(agentId, "policy")); }} />
            </div>
          ) : null}
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Segmented
              label="Show agents"
              value={filter}
              onChange={setFilter}
              options={[{value: "all", label: "All", count: counts.all}, {value: "active", label: "Active", count: counts.active}, {value: "paused", label: "Paused", count: counts.paused}]}
            />
            <label className="ml-auto w-full min-w-[220px] sm:w-[300px]">
              <span className="sr-only">Find an agent by name or address</span>
              <input type="search" className="field" placeholder="Find an agent" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
          </div>

          {visible.length === 0 ? (
            <Empty
              className="mt-4"
              title="No agents match"
              text="Try another name or address, or show all agents."
              action={<button type="button" className="secondary-button" onClick={() => { setQuery(""); setFilter("all"); }}>Show all agents</button>}
            />
          ) : (
            <div className="panel mt-4 overflow-x-auto p-2 md:p-2">
              <table className="data-table md:min-w-[720px]">
                <thead>
                  <tr>
                    <th scope="col" className="w-[30%]">Agent</th>
                    <th scope="col" className="w-[30%]">Spent today</th>
                    <th scope="col" className="hidden w-[16%] !text-right md:table-cell">Per payment</th>
                    <th scope="col" className="hidden w-[14%] sm:table-cell">Status</th>
                    <th scope="col" className="hidden w-[10%] !text-right md:table-cell">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((agent) => {
                    const spent = spentToday(payments, agent.id);
                    const pending = waitingForYou(snapshot.data, agent.id).length;
                    const href = agentHref(agent.id);
                    return (
                      <tr key={agent.id} className="is-link cursor-pointer" onClick={() => navigateTo(href)}>
                        <td>
                          <a href={href} onClick={(event) => { event.preventDefault(); event.stopPropagation(); navigateTo(href); }} className="flex items-center gap-3">
                            <AgentAvatar seed={agent.id} size={30} />
                            <span className="min-w-0">
                              <span className="block truncate font-medium text-fg">{agentName(agent)}</span>
                              <span className="block font-mono text-[12px] text-faint">{agent.address ? shortAddress(agent.address) : "Address pending"}</span>
                            </span>
                          </a>
                        </td>
                        <td>
                          <span className="flex items-center gap-3">
                            <SpendMeter className="hidden flex-1 md:block" spent={spent} limit={agent.policy.dailyLimitUsdc} label={`${agentName(agent)} spent today`} />
                            <span className="shrink-0 text-[13px] text-soft">{usdc(spent)} of {usdc(agent.policy.dailyLimitUsdc)}</span>
                          </span>
                          <span className="mt-1 block text-[13px] sm:hidden">
                            {!agentHasWallet(agent) ? <Result kind="wait">Setting up</Result>
                              : pending > 0 ? <Result kind="wait">{pending} waiting</Result>
                                : agent.policy.active ? <Result kind="ok">Active</Result> : <Result kind="off">Paused</Result>}
                          </span>
                        </td>
                        <td className="hidden text-right text-fg md:table-cell">{usdc(agent.policy.transactionCapUsdc)}</td>
                        <td className="hidden sm:table-cell">
                          {!agentHasWallet(agent) ? <Result kind="wait">Setting up</Result>
                            : pending > 0 ? <Result kind="wait">{pending} waiting</Result>
                              : agent.policy.active ? <Result kind="ok">Active</Result> : <Result kind="off">Paused</Result>}
                        </td>
                        <td className="hidden text-right text-muted md:table-cell">{timeAgo(agent.createdAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {externalWallets.length > 0 ? (
        <section aria-labelledby="external-title" className="mt-12">
          <h2 id="external-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">External wallets</h2>
          <p className="mt-1 text-[14px] text-muted">Your own wallets with a Nexora policy, on chains without Circle agent wallets.</p>
          <ul className="mt-3">
            {externalWallets.map((wallet) => {
              const href = agentHref(wallet.id, "policy");
              const chains = (wallet.chainWallets ?? []).map((item) => item.chain).filter(Boolean).join(", ");
              return (
                <li key={wallet.id} className="border-b border-[rgb(var(--c-line)/0.07)]">
                  <a href={href} onClick={(event) => { event.preventDefault(); navigateTo(href); }} className="-mx-3 flex items-center gap-4 rounded-[12px] px-3 py-3.5 hover:bg-[rgb(var(--c-line)/0.04)]">
                    <span className="min-w-0 flex-1">
                      <span className="block font-mono text-[14px] text-fg">{wallet.address ? shortAddress(wallet.address) : "External wallet"}</span>
                      <span className="block text-[13px] text-muted">{chains || "External chain"}</span>
                    </span>
                    <span className="text-[13px] text-soft">{usdc(wallet.policy.dailyLimitUsdc)} a day</span>
                    <span className="text-link text-[14px]">Edit policy</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className="mt-14">
        <div id="plan" className="scroll-mt-24" />
        <PlanSubscriptionCard planId="premium_agent_automation" subscriptions={snapshot.data?.subscriptions ?? []} onActivated={async () => { await snapshot.refetch(); }} />
      </div>

      {drawer && address ? <CreateAgentDrawer operator={address} firstAgent={ownAgents.length === 0} onClose={() => setDrawer(false)} onCreated={async (id) => { await snapshot.refetch(); navigateTo(agentHref(id)); }} /> : null}
    </div>
  );
}

/** Side drawer: starter limits for a new agent, checked before anything is sent. */
function CreateAgentDrawer({operator, firstAgent, onClose, onCreated}: {operator: string; firstAgent: boolean; onClose: () => void; onCreated: (id: string) => Promise<void>}) {
  const {arcName} = useArcName(operator as `0x${string}`);
  // The first agent takes your .arc name; later ones get a name of their own.
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const shownName = nameTouched ? name : name || (firstAgent ? arcName ?? "" : "");
  const nameError = shownName.trim().length > 120 ? "Keep the name under 120 characters." : "";
  const [daily, setDaily] = useState("400");
  const [cap, setCap] = useState("45");
  const [saving, setSaving] = useState(false);
  const firstField = useRef<HTMLInputElement>(null);
  const dailyN = Number(daily);
  const capN = Number(cap);
  const dailyError = !daily.trim() || !Number.isFinite(dailyN) || dailyN <= 0 ? "Enter a daily limit above zero." : "";
  const capError = !cap.trim() || !Number.isFinite(capN) || capN <= 0 ? "Enter a per-payment limit above zero." : capN > dailyN ? "Per payment can't be more than the daily limit." : "";

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function create() {
    if (dailyError || capError || nameError) return;
    setSaving(true);
    const toastId = toast.loading("Creating the agent wallet…");
    try {
      const result = await apiPost<{id: string; circleWalletStatus: string}>("/api/agents", {
        operatorAddress: operator,
        arcName: shownName.trim() || undefined,
        dailyLimitUsdc: dailyN,
        transactionCapUsdc: capN
      });
      toast.success("Agent created. Its wallet address can take a moment to appear.", {id: toastId});
      onClose();
      await onCreated(result.id);
    } catch (error) {
      toast.error(userFacingPaymentError(error, "The agent wasn't created. Try again in a moment."), {id: toastId});
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[60]">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/55" onClick={onClose} />
      <section role="dialog" aria-modal="true" aria-labelledby="create-title" className="absolute right-0 top-0 flex h-full w-[min(440px,100vw)] flex-col overflow-y-auto bg-panel p-6 shadow-[inset_1px_0_0_rgb(var(--c-line)/0.1)]">
        <h2 id="create-title" className="text-[22px] font-semibold tracking-[-0.02em] text-fg">Create agent</h2>
        <p className="mt-1 text-[14px] text-muted">The agent gets a Circle wallet on each enabled chain. These limits apply from its first payment.</p>
        <form className="mt-6 space-y-5" onSubmit={(event) => { event.preventDefault(); void create(); }}>
          <label className="block">
            <span className="text-[14px] font-medium text-soft">Name</span>
            <input ref={firstField} className="field mt-1.5" value={shownName} onChange={(event) => { setNameTouched(true); setName(event.target.value); }} placeholder="research-agent" aria-invalid={nameError ? true : undefined} aria-describedby="name-help" />
            <span id="name-help" className={`mt-1.5 block text-[13px] ${nameError ? "text-magenta" : "text-faint"}`}>{nameError || "Optional. Helps you tell your agents apart."}</span>
          </label>
          <label className="block">
            <span className="text-[14px] font-medium text-soft">Daily limit</span>
            <span className="relative mt-1.5 block">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted">$</span>
              <input className="field pl-7" inputMode="decimal" value={daily} onChange={(event) => setDaily(event.target.value)} aria-invalid={dailyError ? true : undefined} aria-describedby="daily-help" />
            </span>
            <span id="daily-help" className={`mt-1.5 block text-[13px] ${dailyError ? "text-magenta" : "text-faint"}`}>{dailyError || "The most it can spend in a day."}</span>
          </label>
          <label className="block">
            <span className="text-[14px] font-medium text-soft">Per payment</span>
            <span className="relative mt-1.5 block">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted">$</span>
              <input className="field pl-7" inputMode="decimal" value={cap} onChange={(event) => setCap(event.target.value)} aria-invalid={capError ? true : undefined} aria-describedby="cap-help" />
            </span>
            <span id="cap-help" className={`mt-1.5 block text-[13px] ${capError ? "text-magenta" : "text-faint"}`}>{capError || "Anything above this is blocked."}</span>
          </label>
          <p className="text-[13px] text-faint">Allowlists, approvals and expiry are set on the agent's Policy tab after it's created.</p>
          <div className="flex gap-2 pt-2">
            <button type="submit" className="action-button" disabled={saving || Boolean(dailyError || capError)} aria-busy={saving || undefined}>{saving ? "Creating…" : "Create agent"}</button>
            <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          </div>
        </form>
      </section>
    </div>
  );
}
