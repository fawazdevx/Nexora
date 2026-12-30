import {useState} from "react";
import toast from "react-hot-toast";
import {useAccount} from "wagmi";
import {Pause, Play} from "lucide-react";
import {apiPost} from "@/lib/api";
import type {SnapshotAgent} from "@/lib/agents";
import {userFacingPaymentError} from "@/lib/user-errors";

/**
 * Stops or restarts an agent's spending. Its limits stay as they are, and so does
 * the onchain record of them; only whether it may pay changes.
 */
export function PauseAgentButton({agent, onChanged}: {agent: SnapshotAgent; onChanged: () => Promise<unknown> | void}) {
  const {address} = useAccount();
  const [busy, setBusy] = useState(false);
  const active = agent.policy.active;
  const isOperator = Boolean(address && address.toLowerCase() === agent.operatorAddress.toLowerCase());

  async function toggle() {
    if (!isOperator) {
      toast.error("Connect this agent's operator wallet to pause or resume it.");
      return;
    }
    setBusy(true);
    const toastId = toast.loading(active ? "Pausing the agent…" : "Resuming the agent…");
    try {
      const policy = agent.policy;
      await apiPost(`/api/agents/${encodeURIComponent(agent.id)}/policies`, {
        operatorAddress: address,
        dailyLimitUsdc: policy.dailyLimitUsdc,
        transactionCapUsdc: policy.transactionCapUsdc,
        contractAllowlist: policy.contractAllowlist,
        recipientAllowlist: policy.recipientAllowlist,
        policyV2: policy.v2,
        txHash: null,
        active: !active
      });
      await onChanged();
      toast.success(active ? "Agent paused. It can't make payments until you resume it." : "Agent resumed. Its limits apply as before.", {id: toastId});
    } catch (error) {
      toast.error(userFacingPaymentError(error, active ? "The agent wasn't paused. Try again." : "The agent wasn't resumed. Try again."), {id: toastId});
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" className="secondary-button min-h-10" onClick={() => void toggle()} disabled={busy} aria-busy={busy || undefined}>
      {active ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
      {active ? "Pause" : "Resume"}
    </button>
  );
}
