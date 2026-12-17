// Client for agent trading on Extended (docs/perps-agent-trading.md).
// Every call needs the operator's signed wallet session; the shared session
// in lib/auth-session.ts asks the wallet to sign only when needed.
// Nexora stores limits and non-secret account metadata only. Stark keys and
// Extended API keys stay in the operator's signer (sdk/perps-signer).

import {apiGet, apiPost} from "@/lib/api";

export type PerpsNetwork = "testnet" | "mainnet";
export type PerpsOrderType = "LIMIT" | "MARKET";

export type PerpsConfig = {
  defaultNetwork: PerpsNetwork;
  mainnetEnabled: boolean;
  signerConfigured: boolean;
  signerTokenTtlSeconds: number;
  approvalTtlSeconds: number;
};

export type PerpsPolicy = {
  agentId: string;
  operatorAddress: string;
  network: PerpsNetwork;
  status: "active" | "paused";
  allowedMarkets: string[];
  allowedOrderTypes: PerpsOrderType[];
  maxOrderNotionalUsd: number;
  dailyNotionalLimitUsd: number;
  maxLeverage: number;
  autoApproveUpToUsd: number;
  subAccountLabel: string | null;
  accountIndex: number | null;
  notes: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type PerpsPolicyInput = Omit<PerpsPolicy, "agentId" | "operatorAddress" | "status" | "version" | "createdAt" | "updatedAt">;

export type PerpsOrderInput = {
  market: string;
  side: "BUY" | "SELL";
  type: PerpsOrderType;
  qty: string;
  price: string;
  leverage: number;
  reduceOnly: boolean;
  postOnly: boolean;
  timeInForce: "GTT" | "IOC" | "FOK";
  clientOrderId?: string;
};

export type PerpsReason = {code: string; message: string};

export type PerpsOrder = {
  id: string;
  agentId: string;
  network: PerpsNetwork;
  accountIndex: number | null;
  order: Required<PerpsOrderInput>;
  orderHash: string;
  notionalUsd: number;
  status: "pending_approval" | "approved" | "blocked" | "rejected" | "token_issued" | "submitted" | "failed";
  reasons: PerpsReason[];
  requestedBy: "operator" | "agent";
  createdAt: string;
  approvalExpiresAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  tokenExpiresAt: string | null;
  externalOrderId: string | null;
  signerError: string | null;
  tokenExpired: boolean;
  approvalLapsed: boolean;
};

export type PerpsCheck = {
  decision: "auto_approved" | "needs_approval" | "blocked";
  reasons: PerpsReason[];
  notionalUsd: number;
  dailyUsedUsd: number;
  orderHash: string;
};

export type AgentPerpsStatus = {
  agentId: string;
  config: PerpsConfig;
  policy: PerpsPolicy | null;
  usage: {dailyUsedUsd: number};
  orders: PerpsOrder[];
};

export type PerpsAgentSummary = {
  agentId: string;
  hasPolicy: boolean;
  status: "active" | "paused" | null;
  network: PerpsNetwork | null;
  subAccountLabel: string | null;
  pendingApprovals: number;
};

export type SignerToken = {token: string; tokenId: string; expiresAt: number; order: PerpsOrder};

const agentPath = (agentId: string) => `/api/agents/${encodeURIComponent(agentId)}/perps`;

export function fetchAgentPerps(agentId: string, operatorAddress: string) {
  return apiGet<AgentPerpsStatus>(`${agentPath(agentId)}?operatorAddress=${operatorAddress}`);
}

export function fetchPerpsSummary(operatorAddress: string) {
  return apiGet<{config: PerpsConfig; agents: PerpsAgentSummary[]}>(`/api/perps/agents?operatorAddress=${operatorAddress}`);
}

export function savePerpsPolicy(agentId: string, operatorAddress: string, policy: PerpsPolicyInput) {
  return apiPost<PerpsPolicy>(`${agentPath(agentId)}/policy`, {operatorAddress, policy});
}

export function setPerpsPaused(agentId: string, operatorAddress: string, paused: boolean) {
  return apiPost<PerpsPolicy>(`${agentPath(agentId)}/${paused ? "pause" : "resume"}`, {operatorAddress});
}

export function checkPerpsOrder(agentId: string, operatorAddress: string, order: PerpsOrderInput) {
  return apiPost<PerpsCheck>(`${agentPath(agentId)}/check`, {operatorAddress, order});
}

export function requestPerpsOrder(agentId: string, operatorAddress: string, order: PerpsOrderInput) {
  return apiPost<PerpsOrder>(`${agentPath(agentId)}/orders`, {operatorAddress, order});
}

export function decidePerpsOrder(agentId: string, operatorAddress: string, orderId: string, decision: "approve" | "reject") {
  return apiPost<PerpsOrder>(`${agentPath(agentId)}/orders/${encodeURIComponent(orderId)}/${decision}`, {operatorAddress});
}

export function requestSignerToken(agentId: string, operatorAddress: string, orderId: string) {
  return apiPost<SignerToken>(`${agentPath(agentId)}/orders/${encodeURIComponent(orderId)}/signer-token`, {operatorAddress});
}

export const perpsStatusLabel: Record<PerpsOrder["status"], string> = {
  pending_approval: "Needs approval",
  approved: "Approved",
  blocked: "Blocked",
  rejected: "Rejected",
  token_issued: "Sent to signer",
  submitted: "On Extended",
  failed: "Failed"
};

export function defaultPolicyInput(): PerpsPolicyInput {
  return {
    network: "testnet",
    allowedMarkets: ["BTC-USD", "ETH-USD"],
    allowedOrderTypes: ["LIMIT"],
    maxOrderNotionalUsd: 500,
    dailyNotionalLimitUsd: 2000,
    maxLeverage: 3,
    autoApproveUpToUsd: 0,
    subAccountLabel: null,
    accountIndex: null,
    notes: null
  };
}
