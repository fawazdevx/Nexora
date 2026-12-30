import {useEffect, useState} from "react";
import {ExternalLink, KeyRound} from "lucide-react";
import {PageHeader} from "@/components/PageHeader";
import {ErrorBanner, Facts, Result} from "@/components/ui";
import {apiGetWithHeaders} from "@/lib/api";
import {shortAddress} from "@/lib/arc";

type DeploymentDashboard = {
  treasury: {
    address: string;
    totalPlatformRevenueUsdc: number;
    marketplaceFeesUsdc: number;
    escrowFeesUsdc: number;
    planRevenueUsdc: number;
    bookedPlanVolumeUsdc?: number;
  };
  fees: {
    x402DefaultBps: number;
    escrowDefaultBps: number;
    saveEarnWithdrawalBps: number;
    deploymentFeeBps: number;
    editable: boolean;
  };
  chains: Array<{
    key: string;
    primary: boolean;
    name: string;
    chainId: number;
    rpcUrl: string;
    explorerUrl: string;
    usdc: string;
    contracts: Record<string, string>;
    features: string[];
  }>;
};

export default function DeploymentDashboardPage() {
  const [dashboard, setDashboard] = useState<DeploymentDashboard | null>(null);
  const [error, setError] = useState("");
  const [adminSecret, setAdminSecret] = useState(() => sessionStorage.getItem("nexora-admin-secret") ?? "");
  const [loading, setLoading] = useState(false);

  function loadDashboard(secret = adminSecret) {
    const trimmedSecret = secret.trim();
    if (!trimmedSecret) {
      setError("Enter the admin secret to view deployments.");
      setDashboard(null);
      return;
    }

    sessionStorage.setItem("nexora-admin-secret", trimmedSecret);
    setLoading(true);
    void apiGetWithHeaders<DeploymentDashboard>("/api/admin/deployments", {"x-admin-secret": trimmedSecret})
      .then((data) => {
        setDashboard(data);
        setError("");
      })
      .catch((requestError) => {
        setDashboard(null);
        setError(requestError instanceof Error ? requestError.message : "Deployment dashboard unavailable");
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    if (adminSecret) loadDashboard(adminSecret);
    // Run once on mount; the submit handler owns later reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <PageHeader
        title="Chain deployments"
        description="Contracts on each chain, the features they enable, and the fee settings they run with. Admin only."
      />

      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          loadDashboard();
        }}
      >
        <label className="min-w-[220px] flex-1 sm:max-w-[360px]">
          <span className="text-[14px] font-medium text-soft">Admin secret</span>
          <input
            className="field mt-1.5"
            type="password"
            value={adminSecret}
            onChange={(event) => setAdminSecret(event.target.value)}
            autoComplete="off"
            aria-describedby="admin-secret-help"
          />
        </label>
        <button className="action-button" type="submit" disabled={loading} aria-busy={loading || undefined}>
          <KeyRound size={16} aria-hidden="true" />
          {loading ? "Unlocking…" : "Unlock"}
        </button>
        <p id="admin-secret-help" className="basis-full text-[13px] text-faint">Sent as an admin header and kept only for this browser session.</p>
      </form>

      {error ? <ErrorBanner className="mt-5" title="Deployments didn't load." text={error} /> : null}

      {dashboard ? (
        <div className="mt-8 flex flex-wrap items-start gap-x-12 gap-y-8">
          <div className="min-w-0 flex-[999_1_480px] space-y-10">
            {(dashboard.chains ?? []).map((chain) => {
              const readyContracts = Object.values(chain.contracts).filter((address) => address.startsWith("0x")).length;
              const totalContracts = Object.keys(chain.contracts).length;
              return (
                <section key={chain.key} aria-labelledby={`chain-${chain.key}`}>
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 id={`chain-${chain.key}`} className="text-[18px] font-semibold text-fg">{chain.name}</h3>
                    <span className="text-[13px] text-muted">Chain ID {chain.chainId}{chain.primary ? ", primary" : ""}</span>
                    <span className="ml-auto">
                      <Result kind={readyContracts === totalContracts ? "ok" : "wait"}>{readyContracts} of {totalContracts} contracts</Result>
                    </span>
                  </div>
                  <Facts
                    className="mt-2"
                    items={[
                      {label: "USDC", value: <ContractLink address={chain.usdc} explorerUrl={chain.explorerUrl} />},
                      ...Object.entries(chain.contracts).map(([label, address]) => ({label: formatLabel(label), value: <ContractLink address={address} explorerUrl={chain.explorerUrl} />}))
                    ]}
                  />
                  {chain.features.length > 0 ? (
                    <p className="mt-3 text-[13px] text-muted">Enables {chain.features.join(", ")}.</p>
                  ) : null}
                </section>
              );
            })}
          </div>

          <aside className="min-w-0 flex-[1_1_300px] space-y-5 lg:max-w-[380px]">
            <section aria-labelledby="fee-config-title" className="panel">
              <h3 id="fee-config-title" className="text-[18px] font-semibold text-fg">Fee settings</h3>
              <Facts
                className="mt-2"
                items={[
                  {label: "x402 payments", value: percent(dashboard.fees.x402DefaultBps)},
                  {label: "Escrow", value: percent(dashboard.fees.escrowDefaultBps)},
                  {label: "Earn withdrawals", value: percent(dashboard.fees.saveEarnWithdrawalBps)},
                  {label: "New deployments", value: percent(dashboard.fees.deploymentFeeBps)}
                ]}
              />
              <p className="mt-3 text-[13px] leading-5 text-faint">Read-only here. Changing a fee is a contract owner transaction, confirmed in a wallet.</p>
            </section>

            <section aria-labelledby="routing-title" className="panel">
              <h3 id="routing-title" className="text-[18px] font-semibold text-fg">Plans</h3>
              <Facts
                className="mt-2"
                items={[
                  {label: "Active plan revenue", value: usd(dashboard.treasury.planRevenueUsdc)},
                  {label: "Booked plan volume", value: usd(dashboard.treasury.bookedPlanVolumeUsdc)}
                ]}
              />
              <p className="mt-3 text-[13px] leading-5 text-faint">Booked volume is plan activity, not USDC collected.</p>
            </section>
          </aside>
        </div>
      ) : null}
    </div>
  );
}

function ContractLink({address, explorerUrl}: {address: string; explorerUrl: string}) {
  if (!address) return <span className="text-faint">Not deployed</span>;
  return (
    <a href={`${explorerUrl.replace(/\/$/, "")}/address/${address}`} target="_blank" rel="noreferrer" className="text-link inline-flex items-center gap-1 font-mono text-[13px]">
      {shortAddress(address)}<ExternalLink size={12} aria-hidden="true" />
    </a>
  );
}

function percent(bps?: number) {
  return `${((bps ?? 0) / 100).toFixed(2)}%`;
}

function usd(value?: number) {
  return `$${(value ?? 0).toFixed(2)}`;
}

function formatLabel(value: string) {
  return value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());
}
