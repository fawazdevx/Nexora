import {useCallback, useEffect, useState} from "react";
import {LineChart, Loader2} from "lucide-react";
import {currentSessionToken} from "@/lib/auth-session";
import {fetchPerpsSummary, type PerpsAgentSummary} from "@/lib/perps-agent";
import {navigateTo} from "@/lib/router";

// Per-agent "Perps trading" status for the Agents page: whether a policy
// exists, active or paused, network, and a link to the agent's controls.

export function useAgentPerpsSummary(operatorAddress: string | undefined) {
  const [rows, setRows] = useState<Record<string, PerpsAgentSummary> | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!operatorAddress) return;
    setLoading(true);
    try {
      const summary = await fetchPerpsSummary(operatorAddress);
      setRows(Object.fromEntries(summary.agents.map((row) => [row.agentId, row])));
    } catch {
      setRows(null);
    } finally {
      setLoading(false);
    }
  }, [operatorAddress]);

  useEffect(() => {
    setRows(null);
    if (operatorAddress && currentSessionToken()) void load();
  }, [operatorAddress, load]);

  return {rows, loading, load};
}

export function AgentPerpsSummary({
  agentId,
  row,
  loaded,
  loading,
  onLoad
}: {
  agentId: string;
  row: PerpsAgentSummary | undefined;
  loaded: boolean;
  loading: boolean;
  onLoad: () => void;
}) {
  const open = () => navigateTo(`/perps?agent=${encodeURIComponent(agentId)}`);
  return (
    <div className="surface mt-3 px-3 py-2.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-slate-300"><LineChart size={14} className="text-orchid" /> Perps trading</span>
        {!loaded ? (
          <button type="button" className="text-xs text-orchid hover:text-white" disabled={loading} onClick={onLoad}>
            {loading ? <Loader2 size={12} className="animate-spin" /> : "Show"}
          </button>
        ) : row?.hasPolicy ? (
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${row.status === "active" ? "border-mint/25 bg-mint/10 text-mint" : "border-amber/25 bg-amber/10 text-amber"}`}>
            {row.status === "active" ? "Active" : "Paused"}
          </span>
        ) : (
          <span className="text-xs text-slate-500">No policy</span>
        )}
      </div>
      {loaded ? (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            {row?.hasPolicy
              ? `Extended ${row.network}${row.subAccountLabel ? ` · ${row.subAccountLabel}` : ""}${row.pendingApprovals ? ` · ${row.pendingApprovals} awaiting approval` : ""}`
              : "This agent cannot trade on Extended yet."}
          </span>
          <button type="button" className="shrink-0 text-orchid hover:text-white" onClick={open}>
            {row?.hasPolicy ? "Open policy" : "Set up"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
