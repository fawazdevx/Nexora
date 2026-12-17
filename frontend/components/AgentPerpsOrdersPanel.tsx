import {useState} from "react";
import {Check, ClipboardCheck, Copy, KeyRound, Loader2, Send, X} from "lucide-react";
import toast from "react-hot-toast";
import {
  checkPerpsOrder,
  decidePerpsOrder,
  perpsStatusLabel,
  requestPerpsOrder,
  requestSignerToken,
  type PerpsCheck,
  type PerpsConfig,
  type PerpsOrder,
  type PerpsOrderInput,
  type PerpsPolicy
} from "@/lib/perps-agent";
import {timeAgo} from "@/lib/time";
import {userFacingPaymentError} from "@/lib/user-errors";

// Check an order against the agent's policy, request it, approve or reject
// queued orders, and hand an approved order to the signer as a one-time token.

const emptyOrder: PerpsOrderInput = {
  market: "BTC-USD",
  side: "BUY",
  type: "LIMIT",
  qty: "",
  price: "",
  leverage: 1,
  reduceOnly: false,
  postOnly: false,
  timeInForce: "GTT"
};

const statusTone: Record<PerpsOrder["status"], string> = {
  pending_approval: "border-amber/25 bg-amber/10 text-amber",
  approved: "border-mint/25 bg-mint/10 text-mint",
  blocked: "border-magenta/25 bg-magenta/10 text-magenta",
  rejected: "border-white/[0.1] bg-white/[0.03] text-slate-400",
  token_issued: "border-plasma/30 bg-plasma/10 text-orchid",
  submitted: "border-mint/25 bg-mint/10 text-mint",
  failed: "border-magenta/25 bg-magenta/10 text-magenta"
};

export function AgentPerpsOrdersPanel({
  agentId,
  operatorAddress,
  policy,
  config,
  orders,
  dailyUsedUsd,
  onChange
}: {
  agentId: string;
  operatorAddress: string;
  policy: PerpsPolicy;
  config: PerpsConfig;
  orders: PerpsOrder[];
  dailyUsedUsd: number;
  onChange: () => Promise<void> | void;
}) {
  const [order, setOrder] = useState<PerpsOrderInput>({...emptyOrder, market: policy.allowedMarkets[0] ?? "BTC-USD"});
  const [check, setCheck] = useState<PerpsCheck | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [token, setToken] = useState<{orderId: string; token: string; expiresAt: number} | null>(null);

  const set = <K extends keyof PerpsOrderInput>(key: K, value: PerpsOrderInput[K]) => {
    setCheck(null);
    setOrder((current) => ({...current, [key]: value}));
  };

  async function run<T>(label: string, action: () => Promise<T>): Promise<T | null> {
    setBusy(label);
    try {
      return await action();
    } catch (error) {
      toast.error(userFacingPaymentError(error, `${label} failed.`));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function runCheck() {
    const result = await run("Check order", () => checkPerpsOrder(agentId, operatorAddress, order));
    if (result) setCheck(result);
  }

  async function submit() {
    const result = await run("Request order", () => requestPerpsOrder(agentId, operatorAddress, order));
    if (!result) return;
    setCheck(null);
    toast.success(result.status === "blocked" ? "Order blocked by policy" : `Order ${perpsStatusLabel[result.status].toLowerCase()}`);
    await onChange();
  }

  async function decide(orderId: string, decision: "approve" | "reject") {
    const result = await run(`${decision}:${orderId}`, () => decidePerpsOrder(agentId, operatorAddress, orderId, decision));
    if (!result) return;
    toast.success(result.status === "blocked" ? "Blocked: the order no longer fits the policy" : decision === "approve" ? "Order approved" : "Order rejected");
    await onChange();
  }

  async function issueToken(orderId: string) {
    const result = await run(`token:${orderId}`, () => requestSignerToken(agentId, operatorAddress, orderId));
    if (!result) return;
    setToken({orderId, token: result.token, expiresAt: result.expiresAt});
    await onChange();
  }

  const decisionCopy = check
    ? check.decision === "auto_approved"
      ? "Within policy: it will be approved automatically."
      : check.decision === "needs_approval"
        ? "Within policy, but you will need to approve it."
        : "Blocked by the agent's policy."
    : null;

  return (
    <section className="panel">
      <p className="section-kicker">Orders</p>
      <h2 className="mt-2 text-lg font-semibold text-white">Check, approve and send to the signer</h2>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
        Agents usually request orders themselves with their registered agent key. You can also request one here. Approved orders reach Extended only through your signer, with a one-time token valid for {config.signerTokenTtlSeconds} seconds.
      </p>
      <p className="mt-2 text-sm text-slate-400">
        Used today: <b className="text-white">${dailyUsedUsd.toLocaleString()}</b> of ${policy.dailyNotionalLimitUsd.toLocaleString()}
      </p>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <select className="field" aria-label="Market" value={order.market} onChange={(event) => set("market", event.target.value)}>
          {policy.allowedMarkets.map((market) => <option key={market} value={market}>{market}</option>)}
        </select>
        <select className="field" aria-label="Side" value={order.side} onChange={(event) => set("side", event.target.value as PerpsOrderInput["side"])}>
          <option value="BUY">Buy / long</option>
          <option value="SELL">Sell / short</option>
        </select>
        <select
          className="field"
          aria-label="Order type"
          value={order.type}
          onChange={(event) => {
            const type = event.target.value as PerpsOrderInput["type"];
            set("type", type);
            set("timeInForce", type === "MARKET" ? "IOC" : "GTT");
            if (type === "MARKET") set("postOnly", false);
          }}
        >
          {policy.allowedOrderTypes.map((type) => <option key={type} value={type}>{type === "LIMIT" ? "Limit" : "Market"}</option>)}
        </select>
        <input className="field" aria-label="Leverage" inputMode="numeric" value={order.leverage} onChange={(event) => set("leverage", Number(event.target.value) || 1)} placeholder="Leverage" />
        <input className="field font-mono" aria-label="Quantity" inputMode="decimal" value={order.qty} onChange={(event) => set("qty", event.target.value)} placeholder="Quantity (e.g. 0.01)" />
        <input
          className="field font-mono"
          aria-label="Price"
          inputMode="decimal"
          value={order.price}
          onChange={(event) => set("price", event.target.value)}
          placeholder={order.type === "MARKET" ? "Worst acceptable price" : "Limit price"}
        />
        <label className="flex items-center gap-2 text-sm text-slate-300">
          <input type="checkbox" checked={order.reduceOnly} onChange={(event) => set("reduceOnly", event.target.checked)} /> Reduce only
        </label>
        {order.type === "LIMIT" ? (
          <label className="flex items-center gap-2 text-sm text-slate-300">
            <input type="checkbox" checked={order.postOnly} onChange={(event) => set("postOnly", event.target.checked)} /> Post only
          </label>
        ) : null}
      </div>

      {check ? (
        <div className={`mt-4 rounded-md border px-3 py-2.5 text-sm ${check.decision === "blocked" ? "border-magenta/25 bg-magenta/10 text-magenta" : check.decision === "needs_approval" ? "border-amber/25 bg-amber/10 text-amber" : "border-mint/25 bg-mint/10 text-mint"}`}>
          <p className="font-medium">Notional ${check.notionalUsd.toLocaleString()}. {decisionCopy}</p>
          {check.reasons.map((reason) => <p key={reason.code} className="mt-1 text-xs opacity-90">{reason.message}</p>)}
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className="secondary-button" disabled={busy !== null || !order.qty || !order.price} onClick={() => void runCheck()}>
          {busy === "Check order" ? <Loader2 size={16} className="animate-spin" /> : <ClipboardCheck size={16} />}
          Check order
        </button>
        <button type="button" className="action-button" disabled={busy !== null || !order.qty || !order.price} onClick={() => void submit()}>
          {busy === "Request order" ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
          Request order
        </button>
      </div>

      {token ? <TokenBox token={token} onDone={() => setToken(null)} /> : null}

      <div className="mt-6">
        <p className="text-sm font-semibold text-white">Recent orders</p>
        {orders.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No orders yet.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {orders.map((item) => (
              <li key={item.id} className="surface flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="text-slate-200">
                    <b className={item.order.side === "BUY" ? "text-mint" : "text-magenta"}>{item.order.side}</b> {item.order.qty} {item.order.market} @ {item.order.price}
                    <span className="text-slate-500"> · {item.order.leverage}x · ${item.notionalUsd.toLocaleString()}{item.order.reduceOnly ? " · reduce only" : ""}</span>
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {item.requestedBy === "agent" ? "Requested by the agent" : "Requested by you"} {timeAgo(item.createdAt)}
                    {item.externalOrderId ? ` · Extended order ${item.externalOrderId}` : ""}
                    {item.signerError ? ` · ${item.signerError}` : ""}
                    {item.reasons.length > 0 && (item.status === "blocked" || item.status === "pending_approval") ? ` · ${item.reasons.map((reason) => reason.message).join(" ")}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusTone[item.status]}`}>
                    {item.approvalLapsed ? "Approval expired" : item.tokenExpired ? "Token expired" : perpsStatusLabel[item.status]}
                  </span>
                  {item.status === "pending_approval" && !item.approvalLapsed ? (
                    <>
                      <button type="button" className="secondary-button min-h-9 px-3 py-1.5 text-xs" disabled={busy !== null} onClick={() => void decide(item.id, "approve")}>
                        {busy === `approve:${item.id}` ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Approve
                      </button>
                      <button type="button" className="secondary-button min-h-9 px-3 py-1.5 text-xs" disabled={busy !== null} onClick={() => void decide(item.id, "reject")}>
                        {busy === `reject:${item.id}` ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />} Reject
                      </button>
                    </>
                  ) : null}
                  {item.status === "approved" && !item.approvalLapsed ? (
                    <button
                      type="button"
                      className="secondary-button min-h-9 px-3 py-1.5 text-xs"
                      disabled={busy !== null || !config.signerConfigured}
                      title={config.signerConfigured ? undefined : "The perps signer is not configured on this Nexora deployment"}
                      onClick={() => void issueToken(item.id)}
                    >
                      {busy === `token:${item.id}` ? <Loader2 size={13} className="animate-spin" /> : <KeyRound size={13} />} Signer token
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function TokenBox({token, onDone}: {token: {orderId: string; token: string; expiresAt: number}; onDone: () => void}) {
  const command = `python -m nexora_perps_signer execute '${token.token}'`;
  return (
    <div className="mt-4 rounded-md border border-plasma/30 bg-plasma/10 p-3 text-sm">
      <p className="font-medium text-white">One-time signer token</p>
      <p className="mt-1 text-xs text-slate-400">
        Valid until {new Date(token.expiresAt * 1000).toLocaleTimeString()}. Pass it to your signer (or let your agent fetch its own). It authorizes this one order only.
      </p>
      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded bg-black/30 p-2 font-mono text-[11px] text-slate-200">{command}</pre>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          className="secondary-button min-h-9 px-3 py-1.5 text-xs"
          onClick={() => void navigator.clipboard.writeText(command).then(() => toast.success("Copied"))}
        >
          <Copy size={13} /> Copy command
        </button>
        <button type="button" className="secondary-button min-h-9 px-3 py-1.5 text-xs" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}
