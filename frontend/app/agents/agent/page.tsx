import {lazy, Suspense, useEffect, useState} from "react";
import {useAccount} from "wagmi";
import {AgentAvatar} from "@/components/AgentAvatar";
import {AgentIdentityPanel} from "@/components/AgentIdentityPanel";
import {AgentCommandModal} from "@/components/AgentCommandModal";
import {AgentFunding, AgentWalletList, CopyButton} from "@/components/AgentWallet";
import {PolicyForm} from "@/components/PolicyForm";
import {PauseAgentButton} from "@/components/PauseAgentButton";
import {ApprovalRequestCard, PaymentIntentCard} from "@/components/Approvals";
import {Empty, ErrorBanner, Facts, Result, Skeleton, SpendMeter, statusResult, Tabs, usdc} from "@/components/ui";
import {useAppSnapshot} from "@/hooks/useAppSnapshot";
import {agentHasWallet, agentHref, agentName, managedAgents, spendWindows, spentToday, waitingForYou, type AgentTab, type SnapshotAgent, operatorWallets, isExternalWallet} from "@/lib/agents";
import type {AppSnapshot} from "@/lib/api";
import {arcTestnet, shortAddress, supportedChains} from "@/lib/arc";
import {navigateTo} from "@/lib/router";
import {formatTimestamp, timeAgo} from "@/lib/time";

const AutomationPage = lazy(() => import("@/app/automation/page"));
const PerpsPage = lazy(() => import("@/app/perps/page"));

const tabs: AgentTab[] = ["overview", "policy", "approvals", "automation", "perps", "history"];

function readTab(): AgentTab {
  const value = new URLSearchParams(window.location.search).get("tab");
  return tabs.includes(value as AgentTab) ? (value as AgentTab) : "overview";
}

/** One agent: its spend, policy, approvals, automation, trading and history, as tabs. */
export default function AgentPage({agentId}: {agentId: string}) {
  const {isConnected} = useAccount();
  const snapshot = useAppSnapshot();
  const agent = operatorWallets(snapshot.data).find((candidate) => candidate.id === agentId);
  const external = agent ? isExternalWallet(agent) : false;
  const [commandOpen, setCommandOpen] = useState(false);
  const [tab, setTab] = useState<AgentTab>(readTab);
  // External wallets only have Overview, Policy and History.
  useEffect(() => {
    if (external && !["overview", "policy", "history"].includes(tab)) setTab("overview");
  }, [external, tab]);
  const waiting = waitingForYou(snapshot.data, agentId);

  useEffect(() => {
    const onPop = () => setTab(readTab());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function changeTab(next: AgentTab) {
    setTab(next);
    window.history.replaceState({}, "", agentHref(agentId, next));
  }

  const back = (
    <a href="/agents" onClick={(event) => { event.preventDefault(); navigateTo("/agents"); }} className="text-link text-[14px]">Agents</a>
  );

  if (snapshot.isLoading) {
    return (
      <div role="status" aria-label="Loading agent" className="space-y-4">
        {back}
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (!agent) {
    return (
      <div>
        {back}
        {snapshot.isError ? (
          <ErrorBanner className="mt-6" title="This agent didn't load." text="Its limits still apply. Try again in a moment." onRetry={() => snapshot.refetch()} />
        ) : (
          <Empty
            className="mt-6"
            title={isConnected ? "Agent not found" : "Connect your wallet"}
            text={isConnected ? "It may belong to another operator wallet, or the link is out of date." : "Connect the operator wallet of this agent to manage it."}
            action={<button type="button" className="secondary-button" onClick={() => navigateTo("/agents")}>See all agents</button>}
          />
        )}
      </div>
    );
  }

  const spent = spentToday(snapshot.data?.payments ?? [], agent.id);

  return (
    <div>
      {back}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
        <AgentAvatar seed={agent.id} size={44} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[30px] font-semibold leading-tight tracking-[-0.035em] text-fg md:text-[34px]">{agentName(agent)}</h1>
          <p className="flex flex-wrap items-center gap-x-3 text-[14px] text-muted">
            {agent.address ? (
              <span className="flex items-center gap-1.5 font-mono text-[13px]">{shortAddress(agent.address)}<CopyButton value={agent.address} label="agent wallet address" /></span>
            ) : null}
            <span>{agent.walletKind === "external_eoa" ? "External wallet" : `Circle wallet on ${arcTestnet.name}`}</span>
          </p>
        </div>
        {!external ? <button type="button" className="secondary-button min-h-10" onClick={() => setCommandOpen(true)}>Describe a change</button> : null}
        {agentHasWallet(agent) ? <PauseAgentButton agent={agent} onChanged={() => snapshot.refetch()} /> : null}
        {!agentHasWallet(agent) ? <Result kind="wait">Setting up</Result> : agent.policy.active ? <Result kind="ok">Active</Result> : <Result kind="off">Paused</Result>}
      </div>
      {!external ? <AgentCommandModal open={commandOpen} selectedAgentId={agent.id} onSelectAgent={() => undefined} onClose={() => setCommandOpen(false)} /> : null}

      {snapshot.isError ? (
        <ErrorBanner className="mt-6" title="Live data didn't load." text="What you see may be out of date. The agent's limits still apply." onRetry={() => snapshot.refetch()} />
      ) : null}

      <div className="mt-6">
        <Tabs
          label="Agent sections"
          value={tab}
          onChange={changeTab}
          tabs={external ? [
            {value: "overview", label: "Overview"},
            {value: "policy", label: "Policy"},
            {value: "history", label: "History"}
          ] : [
            {value: "overview", label: "Overview"},
            {value: "policy", label: "Policy"},
            {value: "approvals", label: "Approvals", badge: waiting.length},
            {value: "automation", label: "Automation"},
            {value: "perps", label: "Perps"},
            {value: "history", label: "History"}
          ]}
        />
      </div>

      <div className="mt-8" role="tabpanel" aria-label={tab}>
        {tab === "overview" ? <OverviewTab agent={agent} spent={spent} waiting={waiting.length} snapshot={snapshot.data} onChanged={() => void snapshot.refetch()} onTab={changeTab} /> : null}
        {tab === "policy" ? (
          <div className="space-y-6">
            <PolicyForm selectedAgentId={agent.id} hideAgentPicker embedded spent={spendWindows(snapshot.data?.payments ?? [], agent.id)} />
            {!external ? <AgentIdentityPanel agentId={agent.id} operatorAddress={agent.operatorAddress} /> : null}
          </div>
        ) : null}
        {tab === "approvals" && !external ? <ApprovalsTab agent={agent} snapshot={snapshot.data} onChanged={() => snapshot.refetch()} /> : null}
        {tab === "automation" && !external ? <Suspense fallback={<Skeleton className="h-40 w-full" />}><AutomationPage scopeAgentId={agent.id} /></Suspense> : null}
        {tab === "perps" && !external ? <Suspense fallback={<Skeleton className="h-40 w-full" />}><PerpsPage agentId={agent.id} /></Suspense> : null}
        {tab === "history" ? <HistoryTab agent={agent} snapshot={snapshot.data} /> : null}
      </div>
    </div>
  );
}

function OverviewTab({agent, spent, waiting, snapshot, onChanged, onTab}: {
  agent: SnapshotAgent;
  spent: number;
  waiting: number;
  snapshot: AppSnapshot | undefined;
  onChanged: () => void;
  onTab: (tab: AgentTab) => void;
}) {
  const policy = agent.policy;
  const v2 = policy.v2;
  const recent = (snapshot?.payments ?? []).filter((payment) => payment.agentId === agent.id).slice(0, 4);
  const deployment = policy.deployments?.[0];
  const explorer = supportedChains.find((chain) => chain.id === deployment?.chainId)?.blockExplorers.default.url ?? arcTestnet.explorerUrl;
  const policyTx = deployment?.txHash ?? policy.txHash ?? null;

  return (
    <div className="flex flex-wrap items-start gap-x-14 gap-y-12">
      <div className="min-w-0 flex-[999_1_520px]">
        <section aria-labelledby="today-title" className="brand-panel">
          <h2 id="today-title" className="text-[15px] font-medium text-soft">Spent today</h2>
          <p className="mt-1.5 flex flex-wrap items-baseline gap-x-3.5">
            <span className="text-[56px] font-medium leading-none tracking-[-0.06em] text-fg">{usdc(spent)}</span>
            <span className="text-[16px] text-muted">of {usdc(policy.dailyLimitUsdc)}, {usdc(Math.max(0, policy.dailyLimitUsdc - spent))} left</span>
          </p>
          <SpendMeter className="mt-5" spent={spent} limit={policy.dailyLimitUsdc} label="Spent today against the daily limit" />
          {!policy.active ? (
            <p className="mt-4 text-[14px] text-muted">This agent is paused, so it can't pay for anything. Saving its policy turns it back on.</p>
          ) : null}
          {waiting > 0 ? (
            <button type="button" onClick={() => onTab("approvals")} className="secondary-button mt-5">
              Review {waiting} waiting payment{waiting === 1 ? "" : "s"}
            </button>
          ) : null}
        </section>

        <section aria-labelledby="recent-agent-title" className="mt-12">
          <div className="flex items-baseline gap-3">
            <h2 id="recent-agent-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Recent payments</h2>
            {recent.length > 0 ? <button type="button" className="text-link ml-auto text-[14px]" onClick={() => onTab("history")}>All history</button> : null}
          </div>
          {recent.length === 0 ? (
            <p className="mt-3 text-[14px] text-muted">No payments yet. When this agent pays for a service, the receipt shows up here.</p>
          ) : (
            <PaymentRows payments={recent} />
          )}
        </section>

        <section aria-labelledby="wallets-title" className="mt-12">
          <h2 id="wallets-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Wallets</h2>
          <div className="mt-2"><AgentWalletList agent={agent} onChanged={onChanged} canAddChains={!isExternalWallet(agent)} /></div>
        </section>
      </div>

      <div className="min-w-0 flex-[1_1_320px] space-y-5 lg:max-w-[400px]">
        <section aria-labelledby="limits-title" className="panel">
          <div className="flex items-baseline gap-3">
            <h2 id="limits-title" className="text-[18px] font-semibold text-fg">Policy</h2>
            <button type="button" className="text-link ml-auto text-[14px]" onClick={() => onTab("policy")}>Edit</button>
          </div>
          <Facts
            className="mt-2"
            items={[
              {label: "Daily limit", value: usdc(policy.dailyLimitUsdc)},
              {label: "Per payment", value: usdc(policy.transactionCapUsdc)},
              ...(v2?.weeklyLimitUsdc ? [{label: "Weekly limit", value: usdc(v2.weeklyLimitUsdc)}] : []),
              ...(v2?.monthlyLimitUsdc ? [{label: "Monthly limit", value: usdc(v2.monthlyLimitUsdc)}] : []),
              ...(v2?.cooldownSeconds ? [{label: "Cooldown", value: `${v2.cooldownSeconds}s between payments`}] : []),
              {label: "Services allowed", value: v2?.serviceAllowlist.length ? String(v2.serviceAllowlist.length) : "Any"},
              {label: "Recipients allowed", value: policy.recipientAllowlist.length ? String(policy.recipientAllowlist.length) : "Any"},
              {label: "Expires", value: v2?.expiresAt ? formatTimestamp(v2.expiresAt) : "Never"},
              {label: "Saved onchain", value: policyTx ? <a className="text-link" href={`${explorer.replace(/\/$/, "")}/tx/${policyTx}`} target="_blank" rel="noreferrer">View transaction</a> : "Not yet"}
            ]}
          />
        </section>

        {!isExternalWallet(agent) ? (
          <section aria-labelledby="funds-title" className="panel">
            <h2 id="funds-title" className="mb-3 text-[18px] font-semibold text-fg">Balance</h2>
            <AgentFunding agent={agent} />
          </section>
        ) : null}
      </div>
    </div>
  );
}

type Payment = AppSnapshot["payments"][number];

function PaymentRows({payments}: {payments: Payment[]}) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="data-table sm:min-w-[560px]">
        <thead>
          <tr>
            <th scope="col" className="w-[42%] !pl-0">Service</th>
            <th scope="col" className="w-[16%] !text-right">Amount</th>
            <th scope="col" className="w-[24%]">Result</th>
            <th scope="col" className="hidden w-[18%] !text-right sm:table-cell">When</th>
          </tr>
        </thead>
        <tbody>
          {payments.map((payment) => {
            const result = statusResult(payment.status);
            const href = `/payments?receipt=${encodeURIComponent(payment.id)}`;
            return (
              <tr key={payment.id} className="is-link cursor-pointer" onClick={() => navigateTo(href)}>
                <td className="!pl-0 font-medium text-fg"><a href={href} onClick={(event) => { event.preventDefault(); event.stopPropagation(); navigateTo(href); }}>{payment.serviceName}</a></td>
                <td className="text-right text-fg">{usdc(payment.amountUsdc)}</td>
                <td><Result kind={result.kind}>{result.word}</Result>{payment.policyReason && result.kind === "no" ? <span className="block text-[12px] text-muted">{payment.policyReason}</span> : null}</td>
                <td className="hidden text-right text-muted sm:table-cell" title={formatTimestamp(payment.createdAt)}>{timeAgo(payment.createdAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function HistoryTab({agent, snapshot}: {agent: SnapshotAgent; snapshot: AppSnapshot | undefined}) {
  const payments = (snapshot?.payments ?? []).filter((payment) => payment.agentId === agent.id);
  if (payments.length === 0) {
    return <Empty title="No payments yet" text="Every payment this agent makes, allowed or blocked, is listed here with its receipt." />;
  }
  return <PaymentRows payments={payments} />;
}

function ApprovalsTab({agent, snapshot, onChanged}: {agent: SnapshotAgent; snapshot: AppSnapshot | undefined; onChanged: () => Promise<unknown>}) {
  const intents = (snapshot?.paymentIntents ?? []).filter((intent) => intent.agentId === agent.id && ["pending_approval", "approved", "executing"].includes(intent.status));
  const requests = (snapshot?.approvalRequests ?? []).filter((request) => request.agentId === agent.id && request.status === "pending");
  const decided = [
    ...(snapshot?.paymentIntents ?? []).filter((intent) => intent.agentId === agent.id && ["rejected", "settled", "failed", "expired", "policy_blocked"].includes(intent.status)).map((intent) => ({id: intent.id, name: intent.normalized.serviceName, amount: intent.normalized.amountUsdc, status: intent.status, when: intent.updatedAt})),
    ...(snapshot?.approvalRequests ?? []).filter((request) => request.agentId === agent.id && request.status !== "pending").map((request) => ({id: request.id, name: request.serviceName, amount: request.amountUsdc, status: request.status, when: request.decidedAt ?? request.updatedAt}))
  ].sort((a, b) => b.when.localeCompare(a.when)).slice(0, 8);

  return (
    <div>
      {intents.length === 0 && requests.length === 0 ? (
        <Empty title="Nothing to review" text={`Payments over this agent's approval line wait here for you. It can pay up to ${usdc(agent.policy.transactionCapUsdc)} at a time.`} />
      ) : (
        <ul className="max-w-[760px] space-y-4">
          {requests.map((request) => <ApprovalRequestCard key={request.id} request={request} agent={agent} operatorAddress={agent.operatorAddress} onChanged={onChanged} />)}
          {intents.map((intent) => <PaymentIntentCard key={intent.id} intent={intent} operatorAddress={agent.operatorAddress} onChanged={onChanged} />)}
        </ul>
      )}

      {decided.length > 0 ? (
        <section aria-labelledby="decided-title" className="mt-12">
          <h2 id="decided-title" className="text-[18px] font-semibold text-fg">Decided</h2>
          <ul className="mt-2 text-[14px]">
            {decided.map((item) => {
              const result = statusResult(item.status);
              return (
                <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[rgb(var(--c-line)/0.07)] py-3 last:border-b-0">
                  <span className="min-w-0 flex-1 font-medium text-fg">{item.name}</span>
                  <span className="text-fg">{usdc(item.amount)}</span>
                  <span className="w-[140px]"><Result kind={result.kind}>{result.word}</Result></span>
                  <span className="w-[80px] text-right text-muted">{timeAgo(item.when)}</span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

