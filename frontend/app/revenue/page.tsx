import {useEffect, useState} from "react";
import toast from "react-hot-toast";
import {useAccount, useSignMessage} from "wagmi";
import {Copy, Download, ExternalLink, Loader2} from "lucide-react";
import {PageHeader} from "@/components/PageHeader";
import {CopyButton} from "@/components/AgentWallet";
import {ErrorBanner, Facts, Skeleton} from "@/components/ui";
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

  const fees = [
    {label: "Agent payments", value: usd(summary?.marketplaceFeesUsdc), note: `${summary?.settledPayments ?? 0} settled`},
    {label: "Escrow", value: usd(summary?.escrowFeesUsdc), note: "released agreements"},
    {label: "SDK settlement", value: usd(summary?.sdkSettlementFeesUsdc), note: summary?.sdkSettlementGrossUsdc ? `${usd(summary.sdkSettlementGrossUsdc)} processed` : "payments settled through the SDK"},
    {label: "Swap", value: usd(summary?.swapFeesUsdc), note: "routes with a collected fee"},
    {label: "Listings", value: usd(summary?.listingFeesUsdc), note: "verified and featured builders"},
    {label: "Developer analytics plans", value: usd(summary?.developerAnalyticsRevenueUsdc), note: "monthly"},
    {label: "Premium automation plans", value: usd(summary?.premiumAutomationRevenueUsdc), note: "monthly"},
    {label: "Enterprise plans", value: usd(summary?.enterprisePolicyRevenueUsdc), note: "policy and compliance exports"}
  ];
  const receipts = dashboard?.feeReceipts ?? [];

  return (
    <div>
      <PageHeader
        title="Fees and treasury"
        description="Fees Nexora has collected, kept apart from the payment volume that produced them."
        action={
          <>
            <ExportButton label="Fees CSV" busy={exporting === "revenue"} onClick={() => void exportCsv("revenue")} />
            <ExportButton label="Receipts CSV" busy={exporting === "receipts"} onClick={() => void exportCsv("receipts")} />
            <ExportButton label="Onchain events CSV" busy={exporting === "indexer"} onClick={() => void exportCsv("indexer")} />
          </>
        }
      />

      {error ? (
        <ErrorBanner className="mt-6" title="Fees didn't load." text="Collected fees are still in the treasury. Try again in a moment." onRetry={() => window.location.reload()} />
      ) : null}

      <dl className="mt-6 flex flex-wrap gap-x-14 gap-y-5">
        {[
          {label: "Fees collected", value: usd(summary?.totalPlatformRevenueUsdc)},
          {label: "Treasury balance", value: dashboard?.treasuryBalance?.available ? usd(dashboard.treasuryBalance.balanceUsdc) : "Unavailable"},
          {label: "Payment volume", value: usd(summary?.marketplaceGrossUsdc)},
          {label: "Receipt exports", value: String(summary?.receiptExportUsageCount ?? 0)}
        ].map((figure) => (
          <div key={figure.label}>
            <dt className="text-[13px] text-muted">{figure.label}</dt>
            <dd className="mt-0.5 text-[28px] font-medium leading-tight tracking-[-0.04em] text-fg">
              {loading && !dashboard ? <Skeleton className="h-8 w-24" /> : figure.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-10 flex flex-wrap items-start gap-x-12 gap-y-10">
        <section aria-labelledby="fees-title" className="min-w-0 flex-[999_1_480px]">
          <h2 id="fees-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Where fees come from</h2>
          <table className="data-table mt-2 w-full table-fixed">
            <caption className="sr-only">Fees by source</caption>
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col" className="hidden sm:table-cell">Detail</th>
                <th scope="col" className="w-[110px] !text-right">Fees</th>
              </tr>
            </thead>
            <tbody>
              {fees.map((fee) => (
                <tr key={fee.label}>
                  <td className="text-fg">{fee.label}</td>
                  <td className="hidden text-muted sm:table-cell">{fee.note}</td>
                  <td className="text-right tabular-nums text-fg">{loading && !dashboard ? <Skeleton className="ml-auto h-4 w-14" /> : fee.value}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {(dashboard?.bySource ?? []).length > 0 ? (
            <>
              <h3 className="mt-8 text-[16px] font-semibold text-fg">Recorded by source</h3>
              <table className="data-table mt-2 w-full table-fixed">
                <caption className="sr-only">Recorded fees and volume by source</caption>
                <thead>
                  <tr>
                    <th scope="col">Source</th>
                    <th scope="col" className="w-[90px]">Kind</th>
                    <th scope="col" className="hidden w-[80px] !text-right sm:table-cell">Count</th>
                    <th scope="col" className="w-[110px] !text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(dashboard?.bySource ?? []).map((source) => (
                    <tr key={source.source}>
                      <td className="truncate text-fg">{source.source}</td>
                      <td className="text-muted">{source.kind === "volume" ? "Volume" : source.kind === "usage" ? "Usage" : "Fees"}</td>
                      <td className="hidden text-right tabular-nums text-muted sm:table-cell">{source.count}</td>
                      <td className="text-right tabular-nums text-fg">{usd(source.kind === "volume" ? source.amountUsdc : source.revenueUsdc)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}
        </section>

        <aside className="min-w-0 flex-[1_1_300px] space-y-5 lg:max-w-[380px]">
          <section aria-labelledby="treasury-title" className="panel">
            <h2 id="treasury-title" className="text-[18px] font-semibold text-fg">Treasury</h2>
            {dashboard?.treasury ? (
              <p className="mt-2 flex items-center gap-2 font-mono text-[13px] text-soft">
                <span className="break-all">{dashboard.treasury}</span>
                <CopyButton value={dashboard.treasury} label="treasury address" />
              </p>
            ) : (
              <p className="mt-2 text-[14px] text-muted">No treasury address is set for this network.</p>
            )}
            <p className="mt-3 text-[13px] leading-5 text-faint">
              {summary?.analyticsSource === "indexed"
                ? `Counted from ${summary.indexedEvents ?? 0} indexed ${arcTestnet.name} events. The treasury balance is the final word on USDC received.`
                : "Counted from Nexora's own records until the onchain indexer catches up. The treasury balance is the final word on USDC received."}
            </p>
          </section>

          <section aria-labelledby="volume-title" className="panel">
            <h2 id="volume-title" className="text-[18px] font-semibold text-fg">Volume, not fees</h2>
            <Facts
              className="mt-2"
              items={[
                {label: "Agent payments", value: usd(summary?.marketplaceGrossUsdc)},
                {label: "Facilitator", value: usd(summary?.facilitatorVolumeUsdc)},
                {label: "Earn deposits", value: usd(summary?.saveEarnDepositVolumeUsdc)},
                {label: "Earn withdrawals", value: usd(summary?.saveEarnWithdrawalVolumeUsdc)}
              ]}
            />
          </section>
        </aside>
      </div>

      <section aria-labelledby="receipts-title" className="mt-12">
        <h2 id="receipts-title" className="text-[20px] font-semibold tracking-[-0.02em] text-fg">Latest fee receipts</h2>
        {loading && !dashboard ? (
          <div className="mt-3 space-y-2" role="status" aria-label="Loading receipts">{[0, 1, 2].map((item) => <Skeleton key={item} className="h-12 w-full" />)}</div>
        ) : receipts.length === 0 ? (
          <p className="mt-2 text-[14px] text-muted">No fee receipts yet. Settled agent payments and released escrows appear here.</p>
        ) : (
          <table className="data-table mt-2 w-full table-fixed">
            <caption className="sr-only">Fee receipts</caption>
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col" className="hidden w-[110px] !text-right md:table-cell">Gross</th>
                <th scope="col" className="w-[100px] !text-right">Fee</th>
                <th scope="col" className="hidden w-[110px] !text-right md:table-cell">Net</th>
                <th scope="col" className="hidden w-[140px] sm:table-cell">Transaction</th>
                <th scope="col" className="w-[90px]"><span className="sr-only">Receipt</span></th>
              </tr>
            </thead>
            <tbody>
              {receipts.map((receipt) => (
                <tr key={receipt.id}>
                  <td>
                    <span className="block truncate text-fg">{receipt.label}</span>
                    <span className="block truncate text-[13px] text-muted">{receipt.source}</span>
                  </td>
                  <td className="hidden text-right tabular-nums text-soft md:table-cell">{usd(receipt.grossUsdc)}</td>
                  <td className="text-right tabular-nums text-fg">{usd(receipt.feeUsdc)}</td>
                  <td className="hidden text-right tabular-nums text-soft md:table-cell">{usd(receipt.netUsdc)}</td>
                  <td className="hidden sm:table-cell">
                    {receipt.txHash ? (
                      <a className="text-link inline-flex items-center gap-1 font-mono text-[13px]" href={`${arcTestnet.explorerUrl}/tx/${receipt.txHash}`} target="_blank" rel="noreferrer">
                        {shortAddress(receipt.txHash)}<ExternalLink size={12} aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="text-faint">Recorded</span>
                    )}
                  </td>
                  <td><ReceiptActions receiptId={receipt.id} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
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
    <span className="flex items-center justify-end gap-3 text-faint">
      <button type="button" className="transition hover:text-fg" onClick={() => void copy()} aria-label="Copy receipt link">
        <Copy size={15} aria-hidden="true" />
      </button>
      <a className="text-link text-[14px]" href={href}>Open</a>
    </span>
  );
}

function ExportButton({label, busy, onClick}: {label: string; busy: boolean; onClick: () => void}) {
  return (
    <button type="button" className="secondary-button min-h-10" onClick={onClick} disabled={busy} aria-busy={busy || undefined}>
      {busy ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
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
