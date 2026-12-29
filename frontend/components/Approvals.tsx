import {useEffect, useRef, useState} from "react";
import toast from "react-hot-toast";
import {PolicySteps, Result, usdc, type Step} from "@/components/ui";
import type {SnapshotAgent} from "@/lib/agents";
import {apiPost, type AppSnapshot} from "@/lib/api";
import {timeAgo, timeUntil} from "@/lib/time";
import {userFacingPaymentError} from "@/lib/user-errors";

type Intent = AppSnapshot["paymentIntents"][number];
type ApprovalRequest = AppSnapshot["approvalRequests"][number];
type Decision = "approve" | "reject";

/** Decisions wait 5 seconds before they are sent, so a wrong click can be undone. */
const HOLD_MS = 5000;

/** Hold a decision for a few seconds with an undo, then send it. */
function useHeldDecision(send: (decision: Decision) => Promise<void>) {
  const [held, setHeld] = useState<Decision | null>(null);
  const [sending, setSending] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);

  function hold(decision: Decision) {
    setHeld(decision);
    timer.current = window.setTimeout(async () => {
      timer.current = null;
      setSending(true);
      try {
        await send(decision);
      } finally {
        setSending(false);
        setHeld(null);
      }
    }, HOLD_MS);
  }

  function undo() {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setHeld(null);
  }

  return {held, sending, hold, undo};
}

function DecisionBar({canApprove, held, sending, hold, undo, extra}: {
  canApprove: boolean;
  held: Decision | null;
  sending: boolean;
  hold: (decision: Decision) => void;
  undo: () => void;
  extra?: React.ReactNode;
}) {
  if (held) {
    return (
      <div className="mt-5" role="status">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[14px] font-medium text-fg">{sending ? (held === "approve" ? "Approving…" : "Rejecting…") : held === "approve" ? "Approving in 5 seconds" : "Rejecting in 5 seconds"}</span>
          {!sending ? <button type="button" className="secondary-button min-h-10 ml-auto" onClick={undo}>Undo</button> : null}
        </div>
        {!sending ? <div className="mt-3 h-1 overflow-hidden rounded-full bg-[var(--tick)]"><div className={`drain h-full rounded-full ${held === "approve" ? "bg-mint" : "bg-magenta"}`} /></div> : null}
      </div>
    );
  }
  return (
    <div className="mt-5 flex flex-wrap gap-2">
      {extra}
      {canApprove ? <button type="button" className="action-button" onClick={() => hold("approve")}>Approve</button> : null}
      <button type="button" className="secondary-button" onClick={() => hold("reject")}>Reject</button>
    </div>
  );
}

export function ApprovalRequestCard({request, agent, operatorAddress, onChanged}: {request: ApprovalRequest; agent?: SnapshotAgent; operatorAddress: string; onChanged: () => Promise<unknown>}) {
  const decision = useHeldDecision(async (choice) => {
    try {
      await apiPost(`/api/agent-approvals/${encodeURIComponent(request.id)}/${choice}`, {operatorAddress});
      await onChanged();
      toast.success(choice === "approve" ? "Approved. The agent can pay for it now." : "Rejected. Nothing was paid.");
    } catch (error) {
      toast.error(userFacingPaymentError(error, "The decision wasn't saved. Try again."));
    }
  });
  const sim = request.simulation;
  const steps: Step[] = [
    ...(agent ? [
      {kind: request.amountUsdc <= agent.policy.transactionCapUsdc ? "ok" : "no", label: "Per payment", detail: `up to ${usdc(agent.policy.transactionCapUsdc)}`, value: usdc(request.amountUsdc)} as Step,
      {kind: sim.dailySpentUsdc + request.amountUsdc <= agent.policy.dailyLimitUsdc ? "ok" : "no", label: "Daily limit", detail: `${usdc(sim.dailySpentUsdc)} spent today`, value: usdc(sim.dailySpentUsdc + request.amountUsdc)} as Step
    ] : []),
    {kind: sim.allowed ? "wait" : "no", label: sim.allowed ? "Needs your approval" : "Blocked by policy", detail: sim.reason ?? undefined}
  ];
  return (
    <li className="panel">
      <CardHead title={request.serviceName} amount={request.amountUsdc} expiresAt={request.expiresAt ?? null} createdAt={request.createdAt} />
      <PolicySteps className="mt-5" steps={steps} />
      {request.note ? <p className="mt-4 text-[14px] text-muted">Note from the agent: {request.note}</p> : null}
      <DecisionBar canApprove={sim.allowed} {...decision} />
    </li>
  );
}

export function PaymentIntentCard({intent, operatorAddress, onChanged}: {intent: Intent; operatorAddress: string; onChanged: () => Promise<unknown>}) {
  const [executing, setExecuting] = useState(false);
  const decision = useHeldDecision(async (choice) => {
    try {
      await apiPost(`/api/payment-intents/${encodeURIComponent(intent.id)}/${choice}`, {operatorAddress});
      await onChanged();
      toast.success(choice === "approve" ? "Approved. Pay it now or let the agent pay it." : "Rejected. Nothing was paid.");
    } catch (error) {
      toast.error(userFacingPaymentError(error, "The decision wasn't saved. Try again."));
    }
  });

  async function execute() {
    setExecuting(true);
    const toastId = toast.loading("Paying through Circle…");
    try {
      await apiPost(`/api/payment-intents/${encodeURIComponent(intent.id)}/execute`, {operatorAddress, confirmed: true});
      await onChanged();
      toast.success("Paid. The receipt is in Payments.", {id: toastId});
    } catch (error) {
      toast.error(userFacingPaymentError(error, "The payment didn't go through. Check its status and try again."), {id: toastId});
    } finally {
      setExecuting(false);
    }
  }

  const steps: Step[] = [
    ...intent.policy.checks.map((check): Step => ({kind: check.status === "pass" ? "ok" : "no", label: check.label, detail: check.detail})),
    intent.status === "pending_approval"
      ? {kind: intent.policy.allowed ? "wait" : "no", label: intent.policy.allowed ? "Needs your approval" : "Blocked by policy", detail: intent.policy.reason ?? undefined}
      : {kind: "ok", label: "Approved", detail: intent.status === "executing" ? "Paying now" : "Ready to pay"}
  ];

  return (
    <li className="panel">
      <CardHead title={intent.normalized.serviceName} amount={intent.normalized.amountUsdc} expiresAt={intent.approval.expiresAt ?? null} createdAt={intent.createdAt} sub={intent.normalized.description} />
      <PolicySteps className="mt-5" steps={steps} />
      {intent.policy.riskFlags.length > 0 ? (
        <ul className="mt-4 space-y-1 text-[14px]">
          {intent.policy.riskFlags.map((flag) => (
            <li key={`${flag.label}-${flag.detail}`}><Result kind={flag.severity === "critical" ? "no" : "wait"}>{flag.label}</Result><span className="ml-2 text-muted">{flag.detail}</span></li>
          ))}
        </ul>
      ) : null}
      {intent.status === "pending_approval" ? (
        <DecisionBar canApprove={intent.policy.allowed} {...decision} />
      ) : (
        <div className="mt-5 flex gap-2">
          <button type="button" className="action-button" onClick={() => void execute()} disabled={executing || intent.status === "executing"} aria-busy={executing || undefined}>
            {executing || intent.status === "executing" ? "Paying…" : `Pay ${usdc(intent.normalized.amountUsdc)} now`}
          </button>
        </div>
      )}
    </li>
  );
}

function CardHead({title, amount, expiresAt, createdAt, sub}: {title: string; amount: number; expiresAt: string | null; createdAt: string; sub?: string}) {

  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="min-w-0 flex-1">
        <h3 className="text-[18px] font-semibold text-fg">{title}</h3>
        {sub ? <p className="mt-0.5 max-w-[640px] text-[14px] text-muted">{sub}</p> : null}
        <p className="mt-1 text-[13px] text-faint">
          Asked {timeAgo(createdAt)}
          {expiresAt ? (timeUntil(expiresAt) === "now" ? ", expired" : `, expires in ${timeUntil(expiresAt)}`) : ""}
        </p>
      </div>
      <span className="text-[28px] font-medium leading-none tracking-[-0.04em] text-fg">{usdc(amount)}</span>
    </div>
  );
}
