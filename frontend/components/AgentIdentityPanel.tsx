import {useCallback, useEffect, useState} from "react";
import {AlertTriangle, BadgeCheck, KeyRound, Loader2, ShieldOff, Signature} from "lucide-react";
import toast from "react-hot-toast";
import {isAddress} from "viem";
import {useAccount, useSignTypedData} from "wagmi";
import {apiDelete, apiGet, apiPost} from "@/lib/api";
import {currentSessionToken} from "@/lib/auth-session";
import {chainLabel} from "@/lib/contracts";
import {shortAddress} from "@/lib/arc";
import {timeAgo} from "@/lib/time";
import {userFacingPaymentError} from "@/lib/user-errors";

// Agent identity and mandates (docs/agent-identity-and-spend-envelopes.md).
// The agent generates its own signing key and keeps it; the operator registers
// the key's address and signs a mandate with their wallet. Only addresses,
// hashes and statuses are shown or sent here.

type Identity = {
  agentId: string;
  mandateVersion: number;
  requireEnvelope: boolean;
  keys: Array<{agentKey: string; registeredAt: string; expiresAt: number; revokedAt: string | null; active: boolean}>;
  mandates: Array<{
    mandateHash: string;
    agentKey: string;
    version: number;
    status: "active" | "superseded" | "revoked";
    validFrom: number;
    validUntil: number;
    chainIds: number[];
    matchesPolicy: boolean;
    createdAt: string;
  }>;
};

type TypedData = {domain: object; types: object; primaryType: string; message: Record<string, unknown>};

export function AgentIdentityPanel({agentId, operatorAddress}: {agentId: string; operatorAddress: string}) {
  const {address} = useAccount();
  const {signTypedDataAsync} = useSignTypedData();
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [newKey, setNewKey] = useState("");
  const [mandateKey, setMandateKey] = useState("");
  const isOperator = Boolean(address && address.toLowerCase() === operatorAddress.toLowerCase());
  const base = `/api/agents/${encodeURIComponent(agentId)}`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await apiGet<Identity>(`${base}/identity?operatorAddress=${operatorAddress}`);
      setIdentity(next);
      setMandateKey((current) => (next.keys.some((key) => key.active && key.agentKey === current) ? current : next.keys.find((key) => key.active)?.agentKey ?? ""));
    } catch (error) {
      toast.error(userFacingPaymentError(error, "Could not load the agent identity."));
    } finally {
      setLoading(false);
    }
  }, [base, operatorAddress]);

  useEffect(() => {
    setIdentity(null);
    setNewKey("");
    // Load without asking for a signature only when a session already exists;
    // otherwise wait for the operator to open the panel.
    if (isOperator && currentSessionToken()) void load();
  }, [agentId, isOperator, load]);

  async function signAndSend(label: string, typedDataPath: string, submitPath: string, success: string) {
    setBusy(label);
    try {
      const typed = await apiGet<TypedData & {mandateHash?: string}>(typedDataPath);
      const {domain, types, primaryType, message} = typed;
      const signature = await signTypedDataAsync({domain, types, primaryType, message} as never);
      await apiPost(submitPath, {operatorAddress, message, signature});
      toast.success(success);
      await load();
    } catch (error) {
      toast.error(userFacingPaymentError(error, `${label} failed.`));
    } finally {
      setBusy(null);
    }
  }

  async function registerKey() {
    const agentKey = newKey.trim();
    if (!isAddress(agentKey)) {
      toast.error("Enter the agent key's address (0x…). Never paste a private key.");
      return;
    }
    await signAndSend(
      "Register key",
      `${base}/keys/typed-data?operatorAddress=${operatorAddress}&agentKey=${agentKey}`,
      `${base}/keys`,
      "Agent key registered."
    );
    setNewKey("");
  }

  async function signMandate() {
    if (!mandateKey) return;
    await signAndSend(
      "Sign mandate",
      `${base}/mandate/typed-data?operatorAddress=${operatorAddress}&agentKey=${mandateKey}`,
      `${base}/mandate`,
      "Mandate signed. Envelopes from this key are now accepted."
    );
  }

  async function revokeMandate() {
    setBusy("Revoke mandate");
    try {
      await apiPost(`${base}/mandate/revoke`, {operatorAddress});
      toast.success("Mandate revoked. The agent's envelopes are no longer accepted.");
      await load();
    } catch (error) {
      toast.error(userFacingPaymentError(error, "Revoke failed."));
    } finally {
      setBusy(null);
    }
  }

  async function revokeKey(agentKey: string) {
    setBusy(`revoke:${agentKey}`);
    try {
      await apiDelete(`${base}/keys/${agentKey}`, {operatorAddress});
      toast.success("Agent key revoked.");
      await load();
    } catch (error) {
      toast.error(userFacingPaymentError(error, "Revoke failed."));
    } finally {
      setBusy(null);
    }
  }

  const activeMandate = identity?.mandates.find((item) => item.status === "active" && item.version === identity.mandateVersion) ?? null;
  const activeKeys = identity?.keys.filter((key) => key.active) ?? [];
  const mandateUsable = Boolean(activeMandate?.matchesPolicy && activeKeys.some((key) => key.agentKey === activeMandate.agentKey));

  return (
    <section className="panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="section-kicker">Agent identity</p>
          <h2 className="mt-2 text-lg font-semibold text-white">Signing key and mandate</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
            Your agent signs each payment with its own key, which Nexora never sees. Register the key's address, then sign a mandate with your wallet that commits to this policy's limits.
          </p>
        </div>
        {identity ? (
          <span className={`status-pill ${mandateUsable ? "border-mint/25 text-mint" : ""}`}>
            {mandateUsable ? <BadgeCheck size={13} /> : <KeyRound size={13} />}
            {mandateUsable ? `Mandate v${activeMandate?.version}` : "No valid mandate"}
          </span>
        ) : null}
      </div>

      {!isOperator ? (
        <p className="mt-4 text-sm text-slate-500">Connect this agent's operator wallet to manage its identity.</p>
      ) : !identity ? (
        <button type="button" className="secondary-button mt-4" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 size={16} className="animate-spin" /> : <KeyRound size={16} />}
          Show agent identity
        </button>
      ) : (
        <div className="mt-5 space-y-4">
          {identity.requireEnvelope && !mandateUsable ? (
            <p className="flex items-start gap-2 rounded-md border border-amber/25 bg-amber/10 px-3 py-2.5 text-sm text-amber">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              This policy requires signed envelopes but the agent has no valid mandate, so its payments are blocked. Sign a mandate below.
            </p>
          ) : null}

          <div className="surface p-4">
            <p className="text-sm font-semibold text-white">Agent keys</p>
            {identity.keys.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">No key registered yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {identity.keys.map((key) => (
                  <li key={`${key.agentKey}-${key.registeredAt}`} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="font-mono text-slate-200" title={key.agentKey}>{shortAddress(key.agentKey)}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        key.active ? "border-mint/25 bg-mint/10 text-mint" : "border-white/[0.1] bg-white/[0.03] text-slate-500"
                      }`}>
                        {key.active ? "Active" : key.revokedAt ? "Revoked" : "Expired"}
                      </span>
                      <span className="text-xs text-slate-500">registered {timeAgo(key.registeredAt)}</span>
                    </span>
                    {key.active ? (
                      <button
                        type="button"
                        className="secondary-button min-h-9 px-3 py-1.5 text-xs"
                        disabled={busy !== null}
                        onClick={() => void revokeKey(key.agentKey)}
                      >
                        {busy === `revoke:${key.agentKey}` ? <Loader2 size={13} className="animate-spin" /> : <ShieldOff size={13} />}
                        Revoke
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <input
                className="field min-w-0 flex-1 font-mono text-sm"
                value={newKey}
                onChange={(event) => setNewKey(event.target.value)}
                placeholder="Agent key address (0x…)"
                aria-label="Agent key address"
                spellCheck={false}
                autoComplete="off"
              />
              <button type="button" className="secondary-button" disabled={busy !== null || !newKey.trim()} onClick={() => void registerKey()}>
                {busy === "Register key" ? <Loader2 size={16} className="animate-spin" /> : <KeyRound size={16} />}
                Register key
              </button>
            </div>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              The agent creates this key itself and gives you only its address. Never paste a private key.
            </p>
          </div>

          <div className="surface p-4">
            <p className="text-sm font-semibold text-white">Mandate</p>
            {activeMandate ? (
              <div className="mt-2 space-y-1 text-sm text-slate-400">
                <p>
                  Version {activeMandate.version} for key <span className="font-mono text-slate-200">{shortAddress(activeMandate.agentKey)}</span>, valid until{" "}
                  {new Date(activeMandate.validUntil * 1000).toLocaleDateString()}.
                </p>
                <p>Chains: {activeMandate.chainIds.map((id) => chainLabel(id)).join(", ")}</p>
                {!activeMandate.matchesPolicy ? (
                  <p className="flex items-center gap-1.5 text-amber">
                    <AlertTriangle size={14} /> The policy changed after you signed. Sign again to accept envelopes.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="mt-2 text-sm text-slate-500">No active mandate. Envelopes from this agent are rejected.</p>
            )}
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <select
                className="field min-w-0 flex-1 font-mono text-sm"
                value={mandateKey}
                onChange={(event) => setMandateKey(event.target.value)}
                disabled={activeKeys.length === 0}
                aria-label="Key for the mandate"
              >
                {activeKeys.length === 0 ? <option value="">Register a key first</option> : null}
                {activeKeys.map((key) => (
                  <option key={key.agentKey} value={key.agentKey}>{shortAddress(key.agentKey)}</option>
                ))}
              </select>
              <button type="button" className="action-button" disabled={busy !== null || !mandateKey} onClick={() => void signMandate()}>
                {busy === "Sign mandate" ? <Loader2 size={16} className="animate-spin" /> : <Signature size={16} />}
                Sign mandate
              </button>
              {activeMandate ? (
                <button type="button" className="danger-button" disabled={busy !== null} onClick={() => void revokeMandate()}>
                  {busy === "Revoke mandate" ? <Loader2 size={16} className="animate-spin" /> : <ShieldOff size={16} />}
                  Revoke
                </button>
              ) : null}
            </div>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              The mandate signs this policy's per-payment cap, daily limit, and service and recipient allowlists. Weekly and monthly limits, cooldown and max units are still enforced, but are not part of the signature.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
