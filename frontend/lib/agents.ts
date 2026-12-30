import type {AppSnapshot} from "@/lib/api";
import {shortAddress} from "@/lib/arc";

export type SnapshotAgent = AppSnapshot["agents"][number];
export type SnapshotPayment = AppSnapshot["payments"][number];

/** The name people see for an agent: its Arc name, else a short form of its wallet. */
export function agentName(agent: Pick<SnapshotAgent, "arcName" | "address" | "id">) {
  if (agent.arcName) return agent.arcName;
  return agent.address ? `Agent ${shortAddress(agent.address)}` : `Agent ${agent.id.slice(0, 6)}`;
}

/** Agents the operator manages in Nexora (externally owned wallets are tracked elsewhere). */
export function managedAgents(snapshot: AppSnapshot | undefined, operator?: string) {
  return (snapshot?.agents ?? []).filter((agent) =>
    agent.walletKind !== "external_eoa"
    && (!operator || agent.operatorAddress.toLowerCase() === operator.toLowerCase())
  );
}

/** Every wallet the operator controls through Nexora, including external wallets with a policy. */
export function operatorWallets(snapshot: AppSnapshot | undefined, operator?: string) {
  return (snapshot?.agents ?? []).filter((agent) => !operator || agent.operatorAddress.toLowerCase() === operator.toLowerCase());
}

export function isExternalWallet(agent: Pick<SnapshotAgent, "walletKind">) {
  return agent.walletKind === "external_eoa";
}

export function agentHasWallet(agent: SnapshotAgent) {
  return Boolean(agent.address) || Boolean(agent.chainWallets?.some((wallet) => Boolean(wallet.address)));
}

function isToday(iso: string) {
  const date = new Date(iso);
  const now = new Date();
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
}

/** Settled spend today, for one agent or for all of them. */
export function spentToday(payments: SnapshotPayment[], agentId?: string) {
  return payments
    .filter((payment) => payment.status === "settled" && isToday(payment.settledAt ?? payment.createdAt) && (!agentId || payment.agentId === agentId))
    .reduce((sum, payment) => sum + Number(payment.amountUsdc || 0), 0);
}

export type WaitingItem = {
  id: string;
  kind: "approval" | "intent";
  agentId: string | null;
  title: string;
  amountUsdc: number;
  expiresAt: string | null;
  createdAt: string;
};

/** Payments waiting for the operator: approval requests and payment intents over the auto-approve line. */
export function waitingForYou(snapshot: AppSnapshot | undefined, agentId?: string): WaitingItem[] {
  if (!snapshot) return [];
  const approvals = snapshot.approvalRequests
    .filter((request) => request.status === "pending" && (!agentId || request.agentId === agentId))
    .map((request): WaitingItem => ({
      id: request.id,
      kind: "approval",
      agentId: request.agentId,
      title: request.serviceName,
      amountUsdc: request.amountUsdc,
      expiresAt: request.expiresAt ?? null,
      createdAt: request.createdAt
    }));
  const intents = snapshot.paymentIntents
    .filter((intent) => intent.status === "pending_approval" && (!agentId || intent.agentId === agentId))
    .map((intent): WaitingItem => ({
      id: intent.id,
      kind: "intent",
      agentId: intent.agentId ?? null,
      title: intent.normalized.serviceName,
      amountUsdc: intent.normalized.amountUsdc,
      expiresAt: intent.approval.expiresAt ?? null,
      createdAt: intent.createdAt
    }));
  return [...approvals, ...intents].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export type AgentTab = "overview" | "policy" | "approvals" | "automation" | "perps" | "history";

export function agentHref(agentId: string, tab: AgentTab = "overview") {
  return `/agents/${encodeURIComponent(agentId)}${tab === "overview" ? "" : `?tab=${tab}`}`;
}

/** Settled spend over the last day, week and month, as the policy form shows it. */
export function spendWindows(payments: SnapshotPayment[], agentId: string) {
  const now = Date.now();
  const sum = (since: number) => payments
    .filter((payment) => payment.status === "settled" && payment.agentId === agentId && Date.parse(payment.createdAt) >= since)
    .reduce((total, payment) => total + Number(payment.amountUsdc || 0), 0);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  return {day: sum(startOfToday.getTime()), week: sum(now - 7 * 86_400_000), month: sum(now - 30 * 86_400_000)};
}
