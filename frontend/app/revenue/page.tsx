import {useEffect, useState} from "react";
import toast from "react-hot-toast";
import {useAccount, useSignMessage} from "wagmi";
import {BarChart3, Bot, Copy, Download, ExternalLink, Landmark, Loader2, ReceiptText, ShieldCheck, WalletCards} from "lucide-react";
import {PageHeader} from "@/components/PageHeader";
import {apiGet, apiPost, apiUrlFor} from "@/lib/api";
import {arcTestnet, shortAddress} from "@/lib/arc";
import {userFacingPaymentError} from "@/lib/user-errors";

type RevenueDashboard = {
  treasury?: string;
  treasuryBalance?: {
    available: boolean;
    balanceUsdc: number;
    asset: string;
    treasury: string;
    updatedAt: string;
  };
  summary: {
    totalPlatformRevenueUsdc: number;
    analyticsSource?: "indexed" | "local";
    indexedEvents?: number;
    marketplaceGrossUsdc: number;
    facilitatorVolumeUsdc?: number;
    marketplaceFeesUsdc: number;
    escrowFeesUsdc: number;
    saveEarnFeesUsdc?: number;
    saveEarnDepositVolumeUsdc?: number;
    saveEarnWithdrawalVolumeUsdc?: number;
    subscriptionRevenueUsdc: number;
    bookedPlanVolumeUsdc?: number;
    developerAnalyticsRevenueUsdc?: number;
    premiumAutomationRevenueUsdc?: number;
    enterprisePolicyRevenueUsdc?: number;
    verifiedBuilderRevenueUsdc?: number;
    sdkSettlementFeesUsdc?: number;
    sdkSettlementGrossUsdc?: number;
    hostedFacilitatorUsageCount?: number;
    swapFeesUsdc?: number;
    listingFeesUsdc?: number;
    receiptExportUsageCount?: number;
    whiteLabelSetupRevenueUsdc?: number;
    settledPayments: number;
    onchainMarketplaceSettlements?: number;
    onchainEscrowReleases?: number;
    publishedServices: number;
    activeAgents: number;
    policySaves: number;
  };
  bySource: Array<{source: string; revenueUsdc: number; amountUsdc?: number; kind?: "revenue" | "volume" | "usage"; count: number}>;
  feeReceipts: Array<{
    id: string;
    source: string;
    label: string;
    grossUsdc: number;
    feeUsdc: number;
    netUsdc: number;
    txHash?: string | null;
    createdAt: string;
  }>;
};

export default function RevenuePage() {
  const {address} = useAccount();
  const {signMessageAsync} = useSignMessage();
  const [dashboard, setDashboard] = useState<RevenueDashboard | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void apiGet<RevenueDashboard>("/api/revenue")
      .then((data) => {
        if (!active) return;
        setDashboard(data);
        setError("");
      })
      .catch((requestError) => {
        if (!active) return;
        setError(requestError instanceof Error ? requestError.message : "Revenue dashboard unavailable");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const summary = dashboard?.summary;

  async function exportCsv(kind: "revenue" | "receipts" | "indexer") {
    if (!address) {
      toast.error("Connect your wallet before exporting reports.");
      return;
    }
    const endpoint = kind === "revenue"
      ? "/api/revenue/export.csv"
      : kind === "receipts"
        ? "/api/receipts/export.csv"
        : "/api/indexer/events/export.csv";
    const filename = kind === "revenue"
      ? "nexora-revenue.csv"
      : kind === "receipts"
        ? "nexora-receipts.csv"
        : "nexora-indexer-events.csv";
    setExporting(kind);
    try {
      const token = await revenueAuthToken(address, signMessageAsync);
      const response = await fetch(apiUrlFor(`${endpoint}?operator=${encodeURIComponent(address)}`), {
        headers: {authorization: `Bearer ${token}`}
      });
      const text = await response.text();
      if (!response.ok) throw new Error(csvErrorMessage(text, response.status));
      downloadText(filename, text);
      toast.success(`${filename} downloaded.`);
    } catch (exportError) {
      if (exportError instanceof Error && /authentication required/i.test(exportError.message)) {
        clearRevenueAuthToken(address);
      }
      toast.error(userFacingPaymentError(exportError, "Export failed. Try again shortly."));
    } finally {
      setExporting(null);
    }
  }

  if (loading && !dashboard) {
    return (
      <div className="space-y-5">
        <PageHeader
          kicker="Treasury"
          title="Revenue dashboard"
          description="Track collected treasury fees separately from gross marketplace volume and booked plan activity."
        />
        <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3, 4, 5].map((item) => (
            <div key={item} className="panel space-y-4">
              <div className="shimmer h-10 w-10 rounded-lg" />
              <div className="shimmer h-3 w-24 rounded" />
              <div className="shimmer h-7 w-28 rounded" />
              <div className="shimmer h-3 w-32 rounded" />
            </div>
          ))}
        </section>
        <section className="grid gap-5 xl:grid-cols-[0.9fr_1.1fr]">
          <div className="panel space-y-3">
            <div className="shimmer h-40 w-full rounded-xl" />
            <div className="shimmer h-24 w-full rounded-xl" />
          </div>
          <div className="panel space-y-3">
            <div className="shimmer h-6 w-32 rounded" />
            {[0, 1, 2].map((item) => (
              <div key={item} className="shimmer h-14 w-full rounded-xl" />
            ))}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        kicker="Treasury"
        title="Revenue dashboard"
        description="Track collected treasury fees separately from gross marketplace volume and booked plan activity."
        action={
          <div className="flex flex-wrap gap-2">
            <ExportButton label="Revenue CSV" busy={exporting === "revenue"} onClick={() => void exportCsv("revenue")} />
            <ExportButton label="Receipts CSV" busy={exporting === "receipts"} onClick={() => void exportCsv("receipts")} />
            <ExportButton label="Indexer CSV" busy={exporting === "indexer"} onClick={() => void exportCsv("indexer")} />
          </div>
        }
      />

      {error ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-magenta/30 bg-magenta/10 p-3 text-sm text-magenta">
          <span>{error}</span>
          <button type="button" className="secondary-button min-h-8 px-3 py-1 text-xs" onClick={() => window.location.reload()}>Retry</button>
        </div>
      ) : null}

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <RevenueMetric icon={<Landmark size={18} />} label="Treasury fees" value={usd(summary?.totalPlatformRevenueUsdc)} detail="collected fee revenue" />
        <RevenueMetric icon={<WalletCards size={18} />} label="Treasury balance" value={dashboard?.treasuryBalance?.available ? usd(dashboard.treasuryBalance.balanceUsdc) : "Unavailable"} detail="on-chain USDC balance" />
        <RevenueMetric icon={<ReceiptText size={18} />} label="Marketplace fees" value={usd(summary?.marketplaceFeesUsdc)} detail={`${summary?.settledPayments ?? 0} settled payments`} />
        <RevenueMetric icon={<ShieldCheck size={18} />} label="Escrow fees" value={usd(summary?.escrowFeesUsdc)} detail="released work agreements" />
        <RevenueMetric icon={<ReceiptText size={18} />} label="SDK settlement fees" value={usd(summary?.sdkSettlementFeesUsdc)} detail={`${usd(summary?.sdkSettlementGrossUsdc)} gross processed`} />
        <RevenueMetric icon={<BarChart3 size={18} />} label="Swap fees" value={usd(summary?.swapFeesUsdc)} detail="only routes with collected fee evidence" />
        <RevenueMetric icon={<Landmark size={18} />} label="Listing fees" value={usd(summary?.listingFeesUsdc)} detail="verified builder and featured listing revenue" />
        <RevenueMetric icon={<BarChart3 size={18} />} label="Analytics plans" value={usd(summary?.developerAnalyticsRevenueUsdc)} detail="monthly developer analytics" />
        <RevenueMetric icon={<Bot size={18} />} label="Automation plans" value={usd(summary?.premiumAutomationRevenueUsdc)} detail="monthly premium agents" />
        <RevenueMetric icon={<ShieldCheck size={18} />} label="Enterprise plans" value={usd(summary?.enterprisePolicyRevenueUsdc)} detail="policy and compliance exports" />
        <RevenueMetric icon={<ReceiptText size={18} />} label="Exports used" value={summary?.receiptExportUsageCount ?? 0} detail="receipt/reconciliation API calls" />
      </section>

      <section className="grid gap-5 xl:grid-cols-[0.9fr_1.1fr]">
        <div className="panel">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm text-slate-400">Treasury verification</p>
              <h2 className="text-xl font-semibold text-white">Fee destination</h2>
            </div>
            <span className="status-pill">USDC</span>
          </div>
          <div className="surface p-4">
            <p className="text-sm text-slate-400">Configured treasury</p>
            <p className="mt-2 break-all font-mono text-base text-white">{dashboard?.treasury || "Treasury address not configured"}</p>
            <p className="mt-3 text-xs leading-5 text-slate-500">
              {summary?.analyticsSource === "indexed"
                ? `Using ${summary.indexedEvents ?? 0} indexed Arc events for contract activity. The treasury balance remains the source of truth for USDC actually received.`
                : "Using local app records until the Arc indexer syncs contract activity. The treasury balance remains the source of truth for USDC actually received."}
            </p>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="surface px-4 py-3">
              <p className="text-xs text-slate-500">Marketplace volume</p>
              <p className="mt-2 text-lg font-semibold text-white">{usd(summary?.marketplaceGrossUsdc)}</p>
            </div>
            <div className="surface px-4 py-3">
              <p className="text-xs text-slate-500">Facilitator volume</p>
              <p className="mt-2 text-lg font-semibold text-white">{usd(summary?.facilitatorVolumeUsdc)}</p>
            </div>
            <div className="surface px-4 py-3">
              <p className="text-xs text-slate-500">Save/Earn deposits</p>
              <p className="mt-2 text-lg font-semibold text-white">{usd(summary?.saveEarnDepositVolumeUsdc)}</p>
            </div>
            <div className="surface px-4 py-3">
              <p className="text-xs text-slate-500">Save/Earn withdrawals</p>
              <p className="mt-2 text-lg font-semibold text-white">{usd(summary?.saveEarnWithdrawalVolumeUsdc)}</p>
            </div>
          </div>
          <div className="mt-4 grid gap-3">
            {(dashboard?.bySource ?? []).map((source) => (
              <div key={source.source} className="surface flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="text-slate-300">{source.source}</span>
                <span className="text-right text-white">
                  {usd(source.kind === "volume" ? source.amountUsdc : source.revenueUsdc)}
                  <span className="text-slate-500"> · {source.kind === "volume" ? "volume" : "fees"} · {source.count}</span>
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="panel">
          <div className="mb-4">
            <p className="text-sm text-slate-400">Latest receipts</p>
            <h2 className="text-xl font-semibold text-white">Fee proof</h2>
          </div>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[680px] text-left text-sm [&_td]:px-3 [&_th]:px-3">
              <caption className="sr-only">Fee receipts</caption>
              <thead className="border-b border-white/[0.08] text-[13px] text-slate-400">
                <tr>
                  <th scope="col" className="py-3 font-medium">Source</th>
                  <th scope="col" className="text-right font-medium">Gross</th>
                  <th scope="col" className="text-right font-medium">Fee</th>
                  <th scope="col" className="text-right font-medium">Net</th>
                  <th scope="col" className="font-medium">Tx</th>
                  <th scope="col" className="font-medium">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {(dashboard?.feeReceipts ?? []).map((receipt) => (
                  <tr key={receipt.id} className="border-b border-white/[0.07] transition-colors hover:bg-white/[0.025]">
                    <td className="py-4">
                      <p className="font-medium text-white">{receipt.label}</p>
                      <p className="mt-1 text-xs text-slate-500">{receipt.source}</p>
                    </td>
                    <td className="text-right font-mono tabular-nums text-slate-200">{usd(receipt.grossUsdc)}</td>
                    <td className="text-right font-mono tabular-nums text-mint">{usd(receipt.feeUsdc)}</td>
                    <td className="text-right font-mono tabular-nums text-slate-200">{usd(receipt.netUsdc)}</td>
                    <td>
                      {receipt.txHash ? (
                        <a className="inline-flex items-center gap-1 text-sky hover:text-white" href={`${arcTestnet.explorerUrl}/tx/${receipt.txHash}`} target="_blank" rel="noreferrer">
                          {shortAddress(receipt.txHash)}
                          <ExternalLink size={13} />
                        </a>
                      ) : (
                        <span className="text-slate-500">recorded</span>
                      )}
                    </td>
                    <td><ReceiptActions receiptId={receipt.id} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="grid gap-3 md:hidden">
            {(dashboard?.feeReceipts ?? []).map((receipt) => (
              <div key={receipt.id} className="surface p-4 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-white">{receipt.label}</p>
                    <p className="mt-1 text-xs text-slate-500">{receipt.source}</p>
                  </div>
                  <ReceiptActions receiptId={receipt.id} />
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div>
                    <p className="text-xs text-slate-500">Gross</p>
                    <p className="mt-1 font-semibold text-white">{usd(receipt.grossUsdc)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Fee</p>
                    <p className="mt-1 font-semibold text-mint">{usd(receipt.feeUsdc)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Net</p>
                    <p className="mt-1 font-semibold text-white">{usd(receipt.netUsdc)}</p>
                  </div>
                </div>
                {receipt.txHash ? (
                  <a className="mt-3 inline-flex items-center gap-1 text-sky hover:text-white" href={`${arcTestnet.explorerUrl}/tx/${receipt.txHash}`} target="_blank" rel="noreferrer">
                    {shortAddress(receipt.txHash)}
                    <ExternalLink size={13} />
                  </a>
                ) : (
                  <p className="mt-3 text-xs text-slate-500">recorded</p>
                )}
              </div>
            ))}
          </div>

          {dashboard && (dashboard.feeReceipts ?? []).length === 0 ? (
            <p className="py-5 text-sm text-slate-400">No fee receipts yet. Marketplace settlements and released escrows will appear here.</p>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function ReceiptActions({receiptId}: {receiptId: string}) {
  const href = `/receipts/${encodeURIComponent(receiptId)}`;
  async function copy() {
    await navigator.clipboard.writeText(`${window.location.origin}${href}`);
    toast.success("Receipt link copied");
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className="secondary-button min-h-9 px-2.5 py-1.5 text-xs" onClick={() => void copy()} aria-label="Copy receipt link">
        <Copy size={13} />
      </button>
      <a className="secondary-button min-h-9 px-2.5 py-1.5 text-xs" href={href} aria-label="Open receipt">
        <ExternalLink size={13} />
      </a>
    </span>
  );
}

function RevenueMetric({icon, label, value, detail}: {icon: React.ReactNode; label: string; value: string | number; detail: string}) {
  return (
    <div className="panel">
      <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-orchid">
        {icon}
      </div>
      <p className="text-sm text-slate-400">{label}</p>
      <p className="mt-2 text-2xl font-semibold text-white">{value}</p>
      <p className="mt-1 text-xs text-slate-500">{detail}</p>
    </div>
  );
}

function ExportButton({label, busy, onClick}: {label: string; busy: boolean; onClick: () => void}) {
  return (
    <button type="button" className="secondary-button min-h-10 px-3 py-2 text-sm" onClick={onClick} disabled={busy}>
      {busy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
      {label}
    </button>
  );
}

async function revenueAuthToken(
  address: string,
  signMessageAsync: (input: {message: string}) => Promise<`0x${string}`>
) {
  const storageKey = revenueAuthStorageKey(address);
  const cached = window.sessionStorage.getItem(storageKey);
  if (cached) return cached;
  const {nonce} = await apiPost<{nonce: string}>("/api/auth/nonce", {address});
  const signature = await signMessageAsync({message: nonce});
  const {token} = await apiPost<{token: string}>("/api/auth/verify", {address, nonce, signature});
  window.sessionStorage.setItem(storageKey, token);
  return token;
}

function clearRevenueAuthToken(address: string) {
  window.sessionStorage.removeItem(revenueAuthStorageKey(address));
}

function revenueAuthStorageKey(address: string) {
  return `nexora:revenue-auth:${address.toLowerCase()}`;
}

function csvErrorMessage(raw: string, status: number) {
  try {
    const parsed = JSON.parse(raw) as {error?: string; message?: string};
    return parsed.error ?? parsed.message ?? `Export failed with HTTP ${status}`;
  } catch {
    return raw.trim() || `Export failed with HTTP ${status}`;
  }
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], {type: "text/csv;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function usd(value?: number | null) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  return `$${Number(value).toFixed(2)}`;
}
