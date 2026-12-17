import {useEffect, useState} from "react";
import {Loader2, Pause, Play, Save, ShieldCheck} from "lucide-react";
import toast from "react-hot-toast";
import {defaultPolicyInput, savePerpsPolicy, setPerpsPaused, type PerpsConfig, type PerpsPolicy, type PerpsPolicyInput} from "@/lib/perps-agent";
import {userFacingPaymentError} from "@/lib/user-errors";

// The agent's Extended trading policy. Limits and non-secret metadata only:
// there is deliberately no field for a Stark key or Extended API key.

type Draft = {
  network: PerpsPolicyInput["network"];
  markets: string;
  limit: boolean;
  market: boolean;
  maxOrderNotionalUsd: string;
  dailyNotionalLimitUsd: string;
  maxLeverage: string;
  autoApproveUpToUsd: string;
  subAccountLabel: string;
  accountIndex: string;
  notes: string;
};

function toDraft(policy: PerpsPolicyInput | PerpsPolicy): Draft {
  return {
    network: policy.network,
    markets: policy.allowedMarkets.join(", "),
    limit: policy.allowedOrderTypes.includes("LIMIT"),
    market: policy.allowedOrderTypes.includes("MARKET"),
    maxOrderNotionalUsd: String(policy.maxOrderNotionalUsd),
    dailyNotionalLimitUsd: String(policy.dailyNotionalLimitUsd),
    maxLeverage: String(policy.maxLeverage),
    autoApproveUpToUsd: String(policy.autoApproveUpToUsd),
    subAccountLabel: policy.subAccountLabel ?? "",
    accountIndex: policy.accountIndex === null ? "" : String(policy.accountIndex),
    notes: policy.notes ?? ""
  };
}

function fromDraft(draft: Draft): PerpsPolicyInput {
  return {
    network: draft.network,
    allowedMarkets: draft.markets.split(",").map((item) => item.trim().toUpperCase()).filter(Boolean),
    allowedOrderTypes: [...(draft.limit ? ["LIMIT" as const] : []), ...(draft.market ? ["MARKET" as const] : [])],
    maxOrderNotionalUsd: Number(draft.maxOrderNotionalUsd),
    dailyNotionalLimitUsd: Number(draft.dailyNotionalLimitUsd),
    maxLeverage: Number(draft.maxLeverage),
    autoApproveUpToUsd: Number(draft.autoApproveUpToUsd || 0),
    subAccountLabel: draft.subAccountLabel.trim() || null,
    accountIndex: draft.accountIndex.trim() === "" ? null : Number(draft.accountIndex),
    notes: draft.notes.trim() || null
  };
}

export function AgentPerpsPolicyPanel({
  agentId,
  operatorAddress,
  policy,
  config,
  onChange
}: {
  agentId: string;
  operatorAddress: string;
  policy: PerpsPolicy | null;
  config: PerpsConfig;
  onChange: () => Promise<void> | void;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(policy ?? defaultPolicyInput()));
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    setDraft(toDraft(policy ?? defaultPolicyInput()));
  }, [agentId, policy]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({...current, [key]: value}));

  async function run(label: string, action: () => Promise<unknown>, success: string) {
    setBusy(label);
    try {
      await action();
      toast.success(success);
      await onChange();
    } catch (error) {
      toast.error(userFacingPaymentError(error, `${label} failed.`));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="section-kicker">Trading policy</p>
          <h2 className="mt-2 text-lg font-semibold text-white">What this agent may trade on Extended</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
            Every order the agent requests is checked against these limits. Saving or pausing invalidates approvals that have not reached the signer yet.
          </p>
        </div>
        {policy ? (
          <span className={`status-pill ${policy.status === "active" ? "border-mint/25 text-mint" : "border-amber/25 text-amber"}`}>
            <ShieldCheck size={13} />
            {policy.status === "active" ? "Active" : "Paused"} · v{policy.version}
          </span>
        ) : (
          <span className="status-pill">No policy yet</span>
        )}
      </div>

      <div className="mt-5 grid gap-4 md:grid-cols-2">
        <Field label="Network">
          <select className="field" value={draft.network} onChange={(event) => set("network", event.target.value as Draft["network"])}>
            <option value="testnet">Extended testnet (Starknet Sepolia)</option>
            <option value="mainnet" disabled={!config.mainnetEnabled}>Extended mainnet{config.mainnetEnabled ? "" : " (disabled)"}</option>
          </select>
        </Field>
        <Field label="Allowed markets" hint="Comma separated, e.g. BTC-USD, ETH-USD">
          <input className="field font-mono" value={draft.markets} onChange={(event) => set("markets", event.target.value)} spellCheck={false} />
        </Field>
        <Field label="Max notional per order (USD)">
          <input className="field" inputMode="decimal" value={draft.maxOrderNotionalUsd} onChange={(event) => set("maxOrderNotionalUsd", event.target.value)} />
        </Field>
        <Field label="Daily notional limit (USD)">
          <input className="field" inputMode="decimal" value={draft.dailyNotionalLimitUsd} onChange={(event) => set("dailyNotionalLimitUsd", event.target.value)} />
        </Field>
        <Field label="Max leverage">
          <input className="field" inputMode="numeric" value={draft.maxLeverage} onChange={(event) => set("maxLeverage", event.target.value)} />
        </Field>
        <Field label="Auto-approve up to (USD)" hint="0 means you approve every order">
          <input className="field" inputMode="decimal" value={draft.autoApproveUpToUsd} onChange={(event) => set("autoApproveUpToUsd", event.target.value)} />
        </Field>
        <Field label="Order types">
          <div className="flex gap-4 pt-2 text-sm text-slate-300">
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.limit} onChange={(event) => set("limit", event.target.checked)} /> Limit</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.market} onChange={(event) => set("market", event.target.checked)} /> Market</label>
          </div>
        </Field>
        <Field label="Sub-account index" hint="0 = main account, 1-9 = sub-accounts. Optional.">
          <input className="field" inputMode="numeric" value={draft.accountIndex} onChange={(event) => set("accountIndex", event.target.value)} />
        </Field>
        <Field label="Sub-account label">
          <input className="field" value={draft.subAccountLabel} onChange={(event) => set("subAccountLabel", event.target.value)} maxLength={64} />
        </Field>
        <Field label="Notes">
          <input className="field" value={draft.notes} onChange={(event) => set("notes", event.target.value)} maxLength={500} />
        </Field>
      </div>
      <p className="mt-3 text-xs leading-5 text-slate-500">
        Never enter a Stark key or Extended API key here. Those stay in your signer; Nexora refuses anything that looks like a key.
      </p>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          className="action-button"
          disabled={busy !== null}
          onClick={() => void run("Save policy", () => savePerpsPolicy(agentId, operatorAddress, fromDraft(draft)), "Trading policy saved")}
        >
          {busy === "Save policy" ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
          {policy ? "Save policy" : "Create policy"}
        </button>
        {policy ? (
          <button
            type="button"
            className="secondary-button"
            disabled={busy !== null}
            onClick={() => void run(
              policy.status === "active" ? "Pause" : "Resume",
              () => setPerpsPaused(agentId, operatorAddress, policy.status === "active"),
              policy.status === "active" ? "Trading paused" : "Trading resumed"
            )}
          >
            {busy === "Pause" || busy === "Resume" ? <Loader2 size={16} className="animate-spin" /> : policy.status === "active" ? <Pause size={16} /> : <Play size={16} />}
            {policy.status === "active" ? "Pause trading" : "Resume trading"}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function Field({label, hint, children}: {label: string; hint?: string; children: React.ReactNode}) {
  return (
    <label className="block">
      <span className="text-xs font-medium uppercase tracking-[0.12em] text-slate-500">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
    </label>
  );
}
