import {useQuery} from "@tanstack/react-query";
import {apiGet} from "@/lib/api";

/** Public platform totals from GET /api/stats. Counts and volumes only. */
export type PlatformStats = {
  updatedAt: string;
  agents: {created: number; active: number; wallets: number; operators: number; externalWallets: number};
  payments: {settledCount: number; volumeUsdc: number; blockedCount: number; bySource: {nexoraUsdc: number; onchainOnlyUsdc: number; facilitatorUsdc: number}};
  escrow: {releasedCount: number; releasedUsdc: number};
  swaps: {count: number; volumeUsdc: number};
  earn: {depositVolumeUsdc: number; withdrawalVolumeUsdc: number};
  services: {live: number; builders: number; earningBuilders: number};
  daily: Array<{date: string; agentsCreated: number; paymentVolumeUsdc: number; payments: number; swapVolumeUsdc: number}>;
};

export function usePlatformStats() {
  return useQuery({
    queryKey: ["platform-stats"],
    queryFn: () => apiGet<PlatformStats>("/api/stats"),
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 1
  });
}

export function formatCount(value: number | undefined) {
  return (value ?? 0).toLocaleString("en-US");
}

/** Whole dollars from $1,000 up; cents below. */
export function formatUsd(value: number | undefined) {
  const n = value ?? 0;
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toLocaleString("en-US", {maximumFractionDigits: 2})}M`;
  return `$${n.toLocaleString("en-US", {minimumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2, maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2})}`;
}
