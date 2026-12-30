import {lazy, Suspense, useEffect, useMemo, useState} from "react";
import {useAccount} from "wagmi";
import {EmbeddedPageContext} from "@/components/PageHeader";
import {ApprovalRequestCard, PaymentIntentCard} from "@/components/Approvals";
import {CopyButton} from "@/components/AgentWallet";
import {Empty, ErrorBanner, Facts, PageTitle, PolicySteps, Result, Segmented, Skeleton, statusResult, usdc, type Step} from "@/components/ui";
import {useAppSnapshot} from "@/hooks/useAppSnapshot";
import {agentHref, agentName, managedAgents, waitingForYou} from "@/lib/agents";
import type {AppSnapshot} from "@/lib/api";
import {arcTestnet, shortAddress, supportedChains} from "@/lib/arc";
import {navigateTo} from "@/lib/router";
import {formatTimestamp, timeAgo} from "@/lib/time";

type Payment = AppSnapshot["payments"][number];
type View = "paid" | "received" | "memory";

const AgentMemoryPage = lazy(() => import("@/app/memory/page"));

function changeViewUrl(view: View) {
  const url = new URL(window.location.href);
  if (view === "memory") url.searchParams.set("view", "memory");
  else url.searchParams.delete("view");
  window.history.replaceState(window.history.state, "", url);
}

function readView(): View {
  return new URLSearchParams(window.location.search).get("view") === "memory" ? "memory" : "paid";
}
type ResultFilter = "all" | "settled" | "blocked" | "failed";

function readReceipt() {
  return new URLSearchParams(window.location.search).get("receipt");
}

function matchesResult(payment: Payment, filter: ResultFilter) {
  if (filter === "all") return true;
  if (filter === "blocked") return payment.status === "policy_blocked";
  if (filter === "failed") return payment.status === "failed";
  return payment.status === "settled";
}

function explorerFor(payment: Payment) {
  const chain = supportedChains.find((item) => item.id === payment.external?.chainId);
  return (chain?.blockExplorers.default.url ?? arcTestnet.explorerUrl).replace(/\/$/, "");
}

/** Payments: what your agents paid and what you received, each with its receipt. */
export default function PaymentsPage() {
  const {address, isConnected} = useAccount();
  const snapshot = useAppSnapshot();
  const agents = managedAgents(snapshot.data);
  const me = address?.toLowerCase();
  const all = useMemo(
    () => [...(snapshot.data?.payments ?? [])].sort((a, b) => Date.parse(b.settledAt ?? b.createdAt) - Date.parse(a.settledAt ?? a.createdAt)),
    [snapshot.data?.payments]
  );
  const received = all.filter((payment) => me && payment.publisherAddress.toLowerCase() === me);
  const paid = all.filter((payment) => !me || payment.publisherAddress.toLowerCase() !== me);

  const [view, setView] = useState<View>(readView);
  const [result, setResult] = useState<ResultFilter>("all");
  const [agentFilter, setAgentFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(readReceipt);

  useEffect(() => {
    const onPop = () => setSelectedId(readReceipt());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // A receipt link may point at a payment you received; open the view it belongs to.
  useEffect(() => {
    if (selectedId && received.some((payment) => payment.id === selectedId)) setView("received");
  }, [selectedId, received.length]); // eslint-disable-line react-hooks/exhaustive-deps

  function select(id: string | null) {
    setSelectedId(id);
    window.history.replaceState({}, "", id ? `/payments?receipt=${encodeURIComponent(id)}` : "/payments");
  }

  const base = view === "paid" ? paid : received;
  const q = query.trim().toLowerCase();
  const rows = base.filter((payment) =>
    matchesResult(payment, result)
    && (view === "received" || agentFilter === "all" || payment.agentId === agentFilter)
    && (!q || payment.serviceName.toLowerCase().includes(q) || (payment.txHash ?? "").toLowerCase().includes(q) || payment.id.toLowerCase().includes(q))
  );
  const selected = all.find((payment) => payment.id === selectedId) ?? null;

  const settled = base.filter((payment) => payment.status === "settled");
  const gross = settled.reduce((sum, payment) => sum + Number(payment.grossAmountUsdc ?? payment.amountUsdc ?? 0), 0);
  const fees = settled.reduce((sum, payment) => sum + Number(payment.platformFeeUsdc ?? 0), 0);
  const net = settled.reduce((sum, payment) => sum + Number(payment.publisherNetUsdc ?? (Number(payment.amountUsdc ?? 0) - Number(payment.platformFeeUsdc ?? 0))), 0);
  const blocked = base.filter((payment) => payment.status === "policy_blocked").length;

  const waiting = waitingForYou(snapshot.data);
  const unassignedIntents = (snapshot.data?.paymentIntents ?? []).filter((intent) => ["pending_approval", "approved", "executing"].includes(intent.status) && !agents.some((agent) => agent.id === intent.agentId));
  const unassignedRequests = (snapshot.data?.approvalRequests ?? []).filter((request) => request.status === "pending" && !agents.some((agent) => agent.id === request.agentId));
  const byAgent = agents.map((agent) => ({agent, count: waiting.filter((item) => item.agentId === agent.id).length})).filter((entry) => entry.count > 0);

  const totals = view === "paid"
    ? [
      {label: "Paid", value: usdc(gross)},
      {label: "Payments", value: String(settled.length)},
      {label: "Blocked by policy", value: String(blocked)}
    ]
    : [
      {label: "Received", value: usdc(gross)},
      {label: "Nexora fee", value: usdc(fees)},
      {label: "Yours after fees", value: usdc(net)}
    ];

  return (
    <div>
      <PageTitle title="Payments" sub="Every payment your agents made, and every payment your endpoints received, each with its receipt." />

      {snapshot.isError ? (
        <ErrorBanner className="mt-6" title="Payments didn't load." text="Receipts are stored safely. Try again in a moment." onRetry={() => snapshot.refetch()} />
      ) : null}

      {isConnected && address && (byAgent.length > 0 || unassignedIntents.length > 0 || unassignedRequests.length > 0) ? (
        <section aria-labelledby="decide-title" className="mt-8">
          <h2 id="decide-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Needs a decision</h2>
          {byAgent.length > 0 ? (
            <ul className="mt-2">
              {byAgent.map(({agent, count}) => (
                <li key={agent.id} className="border-b border-[rgb(var(--c-line)/0.07)] last:border-b-0">
                  <a href={agentHref(agent.id, "approvals")} onClick={(event) => { event.preventDefault(); navigateTo(agentHref(agent.id, "approvals")); }} className="-mx-3 flex items-center gap-4 rounded-[12px] px-3 py-3 hover:bg-[rgb(var(--c-line)/0.03)]">
                    <span className="flex-1 font-medium text-fg">{agentName(agent)}</span>
                    <Result kind="wait">{count} waiting</Result>
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          {unassignedRequests.length > 0 || unassignedIntents.length > 0 ? (
            <ul className="mt-4 space-y-4">
              {unassignedRequests.map((request) => <ApprovalRequestCard key={request.id} request={request} operatorAddress={address} onChanged={() => snapshot.refetch()} />)}
              {unassignedIntents.map((intent) => <PaymentIntentCard key={intent.id} intent={intent} operatorAddress={address} onChanged={() => snapshot.refetch()} />)}
            </ul>
          ) : null}
        </section>
      ) : null}

      <div className="mt-8">
        <Segmented
          label="Which payments"
          value={view}
          onChange={(next) => { setView(next); setAgentFilter("all"); changeViewUrl(next); }}
          options={[{value: "paid", label: "Paid by your agents", count: paid.length}, {value: "received", label: "Received by you", count: received.length}, {value: "memory", label: "By service and purpose"}]}
        />
      </div>

      {view === "memory" ? (
        <div className="mt-6">
          <EmbeddedPageContext.Provider value>
            <Suspense fallback={<Skeleton className="h-40 w-full" />}><AgentMemoryPage /></Suspense>
          </EmbeddedPageContext.Provider>
        </div>
      ) : (
      <>
      <dl className="mt-6 flex flex-wrap gap-x-14 gap-y-4">
        {totals.map((total) => (
          <div key={total.label}>
            <dt className="text-[13px] text-muted">{total.label}</dt>
            <dd className="mt-0.5 text-[28px] font-medium leading-tight tracking-[-0.04em] text-fg">{snapshot.isLoading ? <Skeleton className="h-8 w-24" /> : total.value}</dd>
          </div>
        ))}
        {view === "received" ? <p className="self-end text-[13px] text-faint">Nexora keeps 2% of each settled payment. The rest goes to your address.</p> : null}
      </dl>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Segmented
          label="Filter by result"
          value={result}
          onChange={setResult}
          options={[{value: "all", label: "All"}, {value: "settled", label: "Settled"}, {value: "blocked", label: "Blocked"}, {value: "failed", label: "Failed"}]}
        />
        {view === "paid" && agents.length > 1 ? (
          <label>
            <span className="sr-only">Agent</span>
            <select className="field h-11 w-auto min-w-[180px]" value={agentFilter} onChange={(event) => setAgentFilter(event.target.value)}>
              <option value="all">All agents</option>
              {agents.map((agent) => <option key={agent.id} value={agent.id}>{agentName(agent)}</option>)}
            </select>
          </label>
        ) : null}
        <label className="ml-auto w-full min-w-[220px] sm:w-[300px]">
          <span className="sr-only">Find a payment by service, receipt or transaction</span>
          <input type="search" className="field" placeholder="Find a payment" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-start gap-5">
        <div className="min-w-0 flex-[999_1_560px]">
          {snapshot.isLoading ? (
            <div className="space-y-2" role="status" aria-label="Loading payments">{[0, 1, 2, 3].map((index) => <Skeleton key={index} className="h-12 w-full" />)}</div>
          ) : !isConnected ? (
            <Empty title="Connect your wallet" text="Connect the operator wallet of your agents to see their payments." />
          ) : base.length === 0 ? (
            <Empty
              title={view === "paid" ? "No payments yet" : "Nothing received yet"}
              text={view === "paid" ? "When one of your agents pays for a service, the receipt appears here." : "When someone pays one of your x402 endpoints, it appears here with the fee and what you keep."}
              action={view === "received" ? <button type="button" className="secondary-button" onClick={() => navigateTo("/docs/api")}>Charge for an endpoint</button> : undefined}
            />
          ) : rows.length === 0 ? (
            <Empty title="No payments match" text="Try another search or result filter." action={<button type="button" className="secondary-button" onClick={() => { setQuery(""); setResult("all"); setAgentFilter("all"); }}>Show all payments</button>} />
          ) : (
            <div className="panel overflow-x-auto p-2 md:p-2">
              <table className="data-table sm:min-w-[640px]">
                <thead>
                  <tr>
                    <th scope="col" className="w-[34%]">Service</th>
                    <th scope="col" className="hidden w-[22%] sm:table-cell">{view === "paid" ? "Agent" : "From"}</th>
                    <th scope="col" className="w-[14%] !text-right">{view === "paid" ? "Amount" : "You keep"}</th>
                    <th scope="col" className="w-[16%]">Result</th>
                    <th scope="col" className="hidden w-[14%] !text-right sm:table-cell">When</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((payment) => {
                    const agent = agents.find((candidate) => candidate.id === payment.agentId);
                    const state = statusResult(payment.status);
                    const on = payment.id === selectedId;
                    return (
                      <tr key={payment.id} className={`is-link cursor-pointer ${on ? "[&>td]:bg-[rgb(var(--c-violet)/0.14)]" : ""}`} onClick={() => select(on ? null : payment.id)}>
                        <td>
                          <button type="button" aria-pressed={on} onClick={(event) => { event.stopPropagation(); select(on ? null : payment.id); }} className="text-left font-medium text-fg">
                            {payment.serviceName}
                          </button>
                        </td>
                        <td className="hidden sm:table-cell">{view === "paid" ? (agent ? agentName(agent) : shortAddress(payment.agentWallet ?? payment.payer)) : shortAddress(payment.payer)}</td>
                        <td className="text-right text-fg">{usdc(view === "paid" ? payment.amountUsdc : payment.publisherNetUsdc ?? payment.amountUsdc)}</td>
                        <td><Result kind={state.kind}>{state.word}</Result></td>
                        <td className="hidden text-right text-muted sm:table-cell" title={formatTimestamp(payment.createdAt)}>{timeAgo(payment.settledAt ?? payment.createdAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {selected ? <ReceiptPanel payment={selected} agentLabel={agents.find((agent) => agent.id === selected.agentId)} onClose={() => select(null)} /> : null}
      </div>
      </>
      )}
    </div>
  );
}

function ReceiptPanel({payment, agentLabel, onClose}: {payment: Payment; agentLabel?: ReturnType<typeof managedAgents>[number]; onClose: () => void}) {
  const state = statusResult(payment.status);
  const explorer = explorerFor(payment);
  const receiptHref = `/receipts/${encodeURIComponent(payment.id)}`;
  const steps: Step[] = payment.status === "policy_blocked"
    ? [
      {kind: "no", label: "Policy check", detail: payment.policyReason ?? "A limit or allowlist blocked it"},
      {kind: "skip", label: "Sign and settle", detail: "Nothing was paid"}
    ]
    : [
      {kind: "ok", label: "Policy check", detail: payment.envelopeHash ? "Signed spend envelope verified" : "Within the agent's limits"},
      {kind: payment.status === "failed" ? "no" : "ok", label: "Signed and verified", detail: payment.external?.paymentScheme ?? "x402"},
      payment.status === "settled"
        ? {kind: "done", label: "Settled", detail: payment.settledAt ? formatTimestamp(payment.settledAt) : undefined, value: usdc(payment.amountUsdc)}
        : payment.status === "failed"
          ? {kind: "no", label: "Not settled", detail: "The payment failed before USDC moved"}
          : {kind: "wait", label: "Settling", detail: "Waiting for the chain"}
    ];

  return (
    <aside aria-labelledby="receipt-title" className="panel w-full min-w-0 flex-[1_1_340px] lg:sticky lg:top-24 lg:max-w-[400px]">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="receipt-title" className="text-[18px] font-semibold text-fg">{payment.serviceName}</h2>
          <p className="mt-0.5"><Result kind={state.kind}>{state.word}</Result></p>
        </div>
        <button type="button" onClick={onClose} className="text-link text-[14px]">Close</button>
      </div>
      <p className="mt-4 text-[34px] font-medium leading-none tracking-[-0.04em] text-fg">{usdc(payment.amountUsdc)}</p>
      <PolicySteps className="mt-5" steps={steps} />
      <Facts
        className="mt-5"
        items={[
          ...(agentLabel ? [{label: "Agent", value: agentName(agentLabel)}] : []),
          {label: "Paid to", value: <span className="font-mono text-[13px]">{shortAddress(payment.publisherAddress)}</span>},
          ...(payment.status === "settled" && payment.platformFeeUsdc ? [{label: "Nexora fee", value: usdc(payment.platformFeeUsdc)}] : []),
          ...(payment.status === "settled" && payment.publisherNetUsdc ? [{label: "Publisher keeps", value: usdc(payment.publisherNetUsdc)}] : []),
          {label: "Network", value: payment.external?.network ?? payment.external?.chain ?? arcTestnet.name},
          {label: "Transaction", value: payment.txHash ? <a className="text-link font-mono text-[13px]" href={`${explorer}/tx/${payment.txHash}`} target="_blank" rel="noreferrer">{shortAddress(payment.txHash)}</a> : "None yet"},
          ...(payment.memo ? [{label: "Memo", value: <span className="font-mono text-[13px]">{shortAddress(payment.memo.memoId)}</span>}] : []),
          {label: "Receipt", value: <span className="flex items-center justify-end gap-1.5 font-mono text-[13px]">{shortAddress(payment.id)}<CopyButton value={`${window.location.origin}${receiptHref}`} label="receipt link" /></span>},
          {label: "Time", value: formatTimestamp(payment.createdAt)}
        ]}
      />
      <div className="mt-5 flex flex-wrap gap-2">
        <a href={receiptHref} onClick={(event) => { event.preventDefault(); navigateTo(receiptHref); }} className="secondary-button min-h-10">Open full receipt</a>
        {payment.txHash ? <a href={`${explorer}/tx/${payment.txHash}`} target="_blank" rel="noreferrer" className="secondary-button min-h-10">View on explorer</a> : null}
      </div>
    </aside>
  );
}
