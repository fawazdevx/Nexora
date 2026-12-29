import {useState} from "react";
import {useAccount} from "wagmi";
import {useConnectModal} from "@rainbow-me/rainbowkit";
import toast from "react-hot-toast";
import {AgentAvatar} from "@/components/AgentAvatar";
import {ErrorBanner, Facts, PageTitle, PolicySteps, Result, Skeleton, SpendMeter, statusResult, usdc} from "@/components/ui";
import {useAppSnapshot} from "@/hooks/useAppSnapshot";
import {agentHasWallet, agentHref, agentName, managedAgents, spentToday, waitingForYou} from "@/lib/agents";
import {apiPost} from "@/lib/api";
import {arcTestnet, shortAddress} from "@/lib/arc";
import {navigateTo} from "@/lib/router";
import {timeAgo, timeUntil} from "@/lib/time";
import {userFacingPaymentError} from "@/lib/user-errors";

function go(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  navigateTo(href);
}

/** Overview: what agents spent today, what is waiting for you, and the latest payments. */
export default function HomePage() {
  const {address, isConnected} = useAccount();
  const {openConnectModal} = useConnectModal();
  const [creating, setCreating] = useState(false);
  const snapshot = useAppSnapshot();
  const data = snapshot.data;
  const agents = managedAgents(data);
  const payments = data?.payments ?? [];
  const waiting = waitingForYou(data);
  const totalToday = spentToday(payments);
  const totalLimit = agents.filter((agent) => agent.policy.active).reduce((sum, agent) => sum + agent.policy.dailyLimitUsdc, 0);
  const alerts = (data?.riskAlerts ?? []).filter((alert) => alert.severity !== "info");

  async function createAgentWallet() {
    if (!address) {
      openConnectModal?.();
      return;
    }
    setCreating(true);
    const toastId = toast.loading("Creating your agent wallet…");
    try {
      const result = await apiPost<{id: string; circleWalletStatus: string}>("/api/agents", {
        operatorAddress: address,
        dailyLimitUsdc: 400,
        transactionCapUsdc: 45
      });
      await snapshot.refetch();
      toast.success("Agent wallet created. Set its limits next.", {id: toastId});
      navigateTo(agentHref(result.id, "policy"));
    } catch (error) {
      toast.error(userFacingPaymentError(error, "The agent wallet wasn't created. Try again in a moment."), {id: toastId});
    } finally {
      setCreating(false);
    }
  }

  const createButton = isConnected ? (
    <button type="button" onClick={createAgentWallet} className="action-button" disabled={creating} aria-busy={creating || undefined}>
      {creating ? "Creating agent…" : "Create agent"}
    </button>
  ) : (
    <button type="button" onClick={() => openConnectModal?.()} className="action-button">Connect wallet</button>
  );

  return (
    <div>
      <PageTitle
        title="Overview"
        sub={isConnected && address ? <>Signed in as {shortAddress(address)} on {arcTestnet.name}.</> : "Connect your wallet to see your agents and payments."}
      />

      {snapshot.isError ? (
        <ErrorBanner
          className="mt-6"
          title="Live data didn't load."
          text="Figures below may be out of date. Your agents' limits still apply while this is down."
          onRetry={() => snapshot.refetch()}
        />
      ) : null}

      {snapshot.isLoading ? (
        <div className="mt-10 space-y-4" role="status" aria-label="Loading overview">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-16 w-80" />
          <Skeleton className="h-2 w-full max-w-[720px]" />
          <Skeleton className="mt-6 h-40 w-full" />
        </div>
      ) : !isConnected || agents.length === 0 ? (
        <FirstAgent connected={isConnected} action={createButton} />
      ) : (
        <>
          <section aria-labelledby="spend-title" className="brand-panel mt-10">
            <h2 id="spend-title" className="text-[15px] font-medium text-soft">Spent today by all agents</h2>
            <p className="mt-1.5 flex flex-wrap items-baseline gap-x-3.5">
              <span className="text-[56px] font-medium leading-none tracking-[-0.06em] text-fg md:text-[76px]">{usdc(totalToday)}</span>
              <span className="text-[16px] text-muted">of {usdc(totalLimit)} across active agents</span>
            </p>
            <SpendMeter className="mt-5 max-w-[720px]" spent={totalToday} limit={totalLimit} label="Spent today against all daily limits" />

            <ul className="mt-8 max-w-[880px]">
              {agents.map((agent) => {
                const spent = spentToday(payments, agent.id);
                const pending = waitingForYou(data, agent.id).length;
                return (
                  <li key={agent.id} className="border-t border-[rgb(var(--c-line)/0.07)]">
                    <a href={agentHref(agent.id)} onClick={(event) => go(event, agentHref(agent.id))} className="-mx-3 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-[12px] px-3 py-3.5 transition-colors hover:bg-[rgb(var(--c-line)/0.03)]">
                      <span className="flex min-w-0 flex-[1_1_220px] items-center gap-3">
                        <AgentAvatar seed={agent.id} size={32} />
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-fg">{agentName(agent)}</span>
                          <span className="block text-[13px] text-muted">{agentHasWallet(agent) ? `${usdc(agent.policy.dailyLimitUsdc)} a day, ${usdc(agent.policy.transactionCapUsdc)} per payment` : "Wallet is being set up"}</span>
                        </span>
                      </span>
                      <span className="flex flex-[1_1_220px] items-center gap-3">
                        <SpendMeter className="flex-1" spent={spent} limit={agent.policy.dailyLimitUsdc} label={`${agentName(agent)} spent today`} />
                        <span className="w-[120px] shrink-0 text-right text-[14px] text-soft">{usdc(spent)} of {usdc(agent.policy.dailyLimitUsdc)}</span>
                      </span>
                      <span className="w-[150px] shrink-0 text-[14px]">
                        {pending > 0 ? <Result kind="wait">{pending} waiting</Result> : agent.policy.active ? <Result kind="ok">Active</Result> : <Result kind="off">Paused</Result>}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>

          <div className="mt-14 flex flex-wrap items-start gap-x-14 gap-y-12">
            <section aria-labelledby="waiting-title" className="min-w-0 flex-[1_1_360px]">
              <h2 id="waiting-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Waiting for you</h2>
              {waiting.length === 0 && alerts.length === 0 ? (
                <p className="mt-3 text-[14px] text-muted">Nothing needs a decision. Payments over an agent's approval line will show up here.</p>
              ) : (
                <ul className="mt-3">
                  {waiting.map((item) => {
                    const agent = agents.find((candidate) => candidate.id === item.agentId);
                    const href = item.agentId ? agentHref(item.agentId, "approvals") : "/agents";
                    return (
                      <li key={`${item.kind}-${item.id}`} className="border-t border-[rgb(var(--c-line)/0.07)]">
                        <a href={href} onClick={(event) => go(event, href)} className="-mx-3 flex items-center gap-4 rounded-[12px] px-3 py-3 transition-colors hover:bg-[rgb(var(--c-line)/0.03)]">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-fg">{item.title}</span>
                            <span className="block text-[13px] text-muted">{agent ? agentName(agent) : "Agent"}{item.expiresAt ? (timeUntil(item.expiresAt) === "now" ? ", expired" : `, expires in ${timeUntil(item.expiresAt)}`) : ""}</span>
                          </span>
                          <span className="text-[15px] font-medium text-fg">{usdc(item.amountUsdc)}</span>
                          <Result kind="wait" className="text-[14px]">Review</Result>
                        </a>
                      </li>
                    );
                  })}
                  {alerts.map((alert) => (
                    <li key={alert.id} className="border-t border-[rgb(var(--c-line)/0.07)] py-3">
                      <Result kind={alert.severity === "critical" ? "no" : "wait"} className="text-[14px] font-medium">{alert.title}</Result>
                      <p className="mt-0.5 pl-[23px] text-[13px] text-muted">{alert.detail}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="network-title" className="min-w-0 flex-[1_1_300px] lg:max-w-[380px]">
              <h2 id="network-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Network</h2>
              <Facts
                className="mt-2"
                items={[
                  {label: "Nexora API", value: <Result kind={data?.readiness.apiConfigured ? "ok" : "no"}>{data?.readiness.apiConfigured ? "Connected" : "Not connected"}</Result>},
                  {label: "Contracts", value: <Result kind={data?.readiness.onchainConfigured ? "ok" : "wait"}>{data?.readiness.onchainConfigured ? "Ready" : "Setup needed"}</Result>},
                  {label: "Circle wallets", value: <Result kind={data?.readiness.circleConfigured ? "ok" : "wait"}>{data?.readiness.circleConfigured ? "Ready" : "Setup needed"}</Result>},
                  {label: "Chain", value: `${arcTestnet.name}, ${arcTestnet.id}`}
                ]}
              />
            </section>
          </div>

          <section aria-labelledby="recent-title" className="mt-14">
            <div className="flex flex-wrap items-baseline gap-3">
              <h2 id="recent-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Recent payments</h2>
              <a href="/payments" onClick={(event) => go(event, "/payments")} className="text-link ml-auto text-[14px]">All payments</a>
            </div>
            {payments.length === 0 ? (
              <p className="mt-3 text-[14px] text-muted">No payments yet. The first paid request from one of your agents appears here with its receipt.</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="data-table sm:min-w-[640px]">
                  <thead>
                    <tr>
                      <th scope="col" className="w-[34%] !pl-0">Service</th>
                      <th scope="col" className="hidden w-[22%] sm:table-cell">Agent</th>
                      <th scope="col" className="w-[14%] !text-right">Amount</th>
                      <th scope="col" className="w-[16%]">Result</th>
                      <th scope="col" className="hidden w-[14%] !text-right sm:table-cell">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.slice(0, 6).map((payment) => {
                      const agent = agents.find((candidate) => candidate.id === payment.agentId);
                      const result = statusResult(payment.status);
                      const href = `/payments?receipt=${encodeURIComponent(payment.id)}`;
                      return (
                        <tr key={payment.id} className="is-link cursor-pointer" onClick={() => navigateTo(href)}>
                          <td className="!pl-0 font-medium text-fg">
                            <a href={href} onClick={(event) => { event.stopPropagation(); go(event, href); }}>{payment.serviceName}</a>
                          </td>
                          <td className="hidden sm:table-cell">{agent ? agentName(agent) : shortAddress(payment.payer)}</td>
                          <td className="text-right text-fg">{usdc(payment.amountUsdc)}</td>
                          <td><Result kind={result.kind}>{result.word}</Result></td>
                          <td className="hidden text-right text-muted sm:table-cell">{timeAgo(payment.createdAt)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/** Empty state: what an agent is and the three steps to a first payment. */
function FirstAgent({connected, action}: {connected: boolean; action: React.ReactNode}) {
  return (
    <section aria-labelledby="first-title" className="mt-10 flex flex-wrap items-start gap-x-14 gap-y-8">
      <div className="min-w-0 flex-[1_1_380px] max-w-[520px]">
        <h2 id="first-title" className="text-[28px] font-semibold leading-tight tracking-[-0.03em] text-fg">Set up your first agent</h2>
        <p className="mt-3 text-[16px] text-soft">
          An agent gets its own USDC wallet on Arc. Before it pays for anything, Nexora checks the payment against limits you set, and anything over your approval line waits for you.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">{action}</div>
        {!connected ? <p className="mt-3 text-[14px] text-faint">Testnet only. You'll need a wallet on {arcTestnet.name}.</p> : null}
      </div>
      <div className="panel min-w-0 flex-[1_1_340px] max-w-[460px]">
        <PolicySteps
          steps={[
            {kind: connected ? "ok" : "go", label: "Connect your wallet", detail: "It becomes the operator of your agents"},
            {kind: connected ? "go" : "skip", label: "Create an agent", detail: "A Circle wallet with starter limits"},
            {kind: "skip", label: "Set its policy", detail: "Daily and per-payment limits, allowlists, approval line"}
          ]}
        />
      </div>
    </section>
  );
}

