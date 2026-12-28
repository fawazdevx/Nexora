// Agent trading on Extended: policies, order requests, approvals and signer
// tokens. Design: docs/perps-agent-trading.md.
//
// Flow: the operator sets an agent's Extended policy. The operator or the agent
// (with its registered agent key) requests an order; the risk check blocks it,
// queues it for approval, or approves it. For an approved order Nexora issues a
// one-time signer token; the operator's signer verifies the token, signs the
// order with the sub-account's Stark key and submits it to Extended, then
// reports the result back. Nexora never sees a Stark key or Extended API key.

import {getAddress, isAddress, recoverTypedDataAddress, type Hex} from "viem";
import {config} from "../../config.js";
import {
  claimSpendEnvelopeNonce,
  isVisibleAgent,
  pushNotification,
  readStore,
  SpendEnvelopeReplayError,
  updateStore,
  type ExtendedPerpsOrderRecord,
  type ExtendedPerpsPolicyRecord,
  type StoreShape
} from "../../store.js";
import {NEXORA_AGENT_DOMAIN} from "../../x402/spend-envelope.js";
import {checkOrder, dailyNotionalUsed, parseOrder, parsePolicyInput, PerpsInputError} from "./policy.js";
import {assertSignerSecret, issueSignerToken, orderHash, SignerTokenError, verifyReportSignature} from "./signer-token.js";

export const AGENT_PERPS_REQUEST_MAX_TTL_SECONDS = 600;
const ORDER_HISTORY_LIMIT = 500;

// EIP-712 message an agent key signs to act on Extended through Nexora. Same
// domain as the spend envelopes; the key must be registered for the agent.
export const agentPerpsRequestTypes = {
  AgentPerpsRequest: [
    {name: "agentId", type: "string"},
    {name: "action", type: "string"},
    {name: "subject", type: "string"},
    {name: "nonce", type: "bytes32"},
    {name: "expiresAt", type: "uint64"}
  ]
} as const;

export type AgentPerpsAction = "submit_order" | "signer_token";

export type AgentPerpsRequestMessage = {
  agentId: string;
  action: AgentPerpsAction;
  subject: string;
  nonce: string;
  expiresAt: number;
};

export type PerpsCaller = {kind: "operator"; operatorAddress: string} | {kind: "agent"; agentKey: string};

export function perpsConfig() {
  return {
    defaultNetwork: "testnet" as const,
    mainnetEnabled: config.perps.mainnetEnabled,
    signerConfigured: config.perps.signerSecret.length >= 32,
    signerTokenTtlSeconds: config.perps.signerTokenTtlSeconds,
    approvalTtlSeconds: config.perps.approvalTtlSeconds
  };
}

export async function agentPerpsStatus(input: {agentId: string; operatorAddress: string; now?: Date}) {
  const store = await readStore();
  operatorAgent(store, input.agentId, input.operatorAddress);
  const now = input.now ?? new Date();
  const policy = findPolicy(store, input.agentId);
  return {
    agentId: input.agentId,
    config: perpsConfig(),
    policy,
    usage: {dailyUsedUsd: dailyNotionalUsed(store.extendedPerpsOrders, input.agentId, now)},
    orders: store.extendedPerpsOrders.filter((item) => item.agentId === input.agentId).slice(0, 50).map((item) => presentOrder(item, now))
  };
}

/** One row per visible agent of the operator, for the Agents page. */
export async function operatorPerpsSummary(operatorAddress: string) {
  const store = await readStore();
  return {
    config: perpsConfig(),
    agents: store.agents
      .filter((agent) => isVisibleAgent(agent) && sameAddress(agent.operatorAddress, operatorAddress))
      .map((agent) => {
        const policy = findPolicy(store, agent.id);
        return {
          agentId: agent.id,
          hasPolicy: Boolean(policy),
          status: policy?.status ?? null,
          network: policy?.network ?? null,
          subAccountLabel: policy?.subAccountLabel ?? null,
          pendingApprovals: store.extendedPerpsOrders.filter((item) => item.agentId === agent.id && item.status === "pending_approval").length
        };
      })
  };
}

export async function upsertPerpsPolicy(input: {agentId: string; operatorAddress: string; policy: unknown; now?: Date}) {
  const parsed = parsePolicyInput(input.policy, config.perps.mainnetEnabled);
  const now = (input.now ?? new Date()).toISOString();
  return updateStore((store) => {
    const agent = operatorAgent(store, input.agentId, input.operatorAddress);
    const existing = findPolicy(store, agent.id);
    const next: ExtendedPerpsPolicyRecord = {
      ...parsed,
      agentId: agent.id,
      operatorAddress: getAddress(agent.operatorAddress),
      status: existing?.status ?? "active",
      version: (existing?.version ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };
    store.extendedPerpsPolicies = [...store.extendedPerpsPolicies.filter((item) => item.agentId !== agent.id), next];
    return next;
  });
}

export async function setPerpsPolicyStatus(input: {agentId: string; operatorAddress: string; status: "active" | "paused"; now?: Date}) {
  return updateStore((store) => {
    const agent = operatorAgent(store, input.agentId, input.operatorAddress);
    const policy = findPolicy(store, agent.id);
    if (!policy) throw Object.assign(new Error("this agent has no Extended trading policy"), {status: 404});
    if (policy.status === input.status) return policy;
    policy.status = input.status;
    // Pausing invalidates outstanding approvals and unused tokens (version bump).
    policy.version += 1;
    policy.updatedAt = (input.now ?? new Date()).toISOString();
    return policy;
  });
}

/** Dry run: the risk decision for an order without recording anything. */
export async function checkPerpsOrder(input: {agentId: string; operatorAddress: string; order: unknown; now?: Date}) {
  const order = parseOrder(input.order);
  const store = await readStore();
  operatorAgent(store, input.agentId, input.operatorAddress);
  const now = input.now ?? new Date();
  const policy = findPolicy(store, input.agentId);
  const risk = checkOrder({
    policy,
    order,
    dailyUsedUsd: dailyNotionalUsed(store.extendedPerpsOrders, input.agentId, now),
    mainnetEnabled: config.perps.mainnetEnabled
  });
  return {order, orderHash: orderHash(order), ...risk};
}

export async function submitPerpsOrder(input: {agentId: string; caller: PerpsCaller; order: unknown; now?: Date}) {
  const order = parseOrder(input.order);
  const hash = orderHash(order);
  const now = input.now ?? new Date();
  return updateStore((store) => {
    const agent = callerAgent(store, input.agentId, input.caller, now);
    const policy = findPolicy(store, agent.id);
    if (store.extendedPerpsOrders.some((item) => item.agentId === agent.id && item.order.clientOrderId === order.clientOrderId)) {
      throw Object.assign(new Error("an order with this clientOrderId already exists for the agent"), {status: 409});
    }
    const risk = checkOrder({
      policy,
      order,
      dailyUsedUsd: dailyNotionalUsed(store.extendedPerpsOrders, agent.id, now),
      mainnetEnabled: config.perps.mainnetEnabled
    });
    const status = risk.decision === "blocked" ? "blocked" : risk.decision === "needs_approval" ? "pending_approval" : "approved";
    const record: ExtendedPerpsOrderRecord = {
      id: `perps_${crypto.randomUUID()}`,
      agentId: agent.id,
      operatorAddress: getAddress(agent.operatorAddress),
      network: policy?.network ?? "testnet",
      accountIndex: policy?.accountIndex ?? null,
      policyVersion: policy?.version ?? 0,
      order,
      orderHash: hash,
      notionalUsd: risk.notionalUsd,
      status,
      reasons: risk.reasons,
      requestedBy: input.caller.kind,
      agentKey: input.caller.kind === "agent" ? getAddress(input.caller.agentKey) : null,
      createdAt: now.toISOString(),
      approvalExpiresAt: status === "blocked" ? null : new Date(now.getTime() + config.perps.approvalTtlSeconds * 1000).toISOString(),
      decidedAt: status === "approved" ? now.toISOString() : null,
      decidedBy: status === "approved" ? "policy" : null,
      tokenId: null,
      tokenIssuedAt: null,
      tokenExpiresAt: null,
      externalOrderId: null,
      signerError: null,
      reportedAt: null
    };
    store.extendedPerpsOrders = [record, ...store.extendedPerpsOrders].slice(0, ORDER_HISTORY_LIMIT);
    if (status === "pending_approval") {
      pushNotification(store, {
        operatorAddress: record.operatorAddress,
        kind: "agent",
        title: "Perps order needs approval",
        detail: `${agent.id}: ${order.side} ${order.qty} ${order.market} at ${order.price} ($${record.notionalUsd})`,
        actionHref: "/perps"
      });
    }
    return presentOrder(record, now);
  });
}

export async function decidePerpsOrder(input: {agentId: string; operatorAddress: string; orderId: string; decision: "approve" | "reject"; now?: Date}) {
  const now = input.now ?? new Date();
  return updateStore((store) => {
    const agent = operatorAgent(store, input.agentId, input.operatorAddress);
    const record = findOrder(store, agent.id, input.orderId);
    if (record.status !== "pending_approval") throw Object.assign(new Error(`order is ${record.status}, not pending approval`), {status: 409});
    if (approvalExpired(record, now)) throw Object.assign(new Error("the approval window for this order has passed"), {status: 409});

    if (input.decision === "reject") {
      Object.assign(record, {status: "rejected", decidedAt: now.toISOString(), decidedBy: getAddress(input.operatorAddress)});
      return presentOrder(record, now);
    }

    // Re-check against the current policy: limits may have changed, and other
    // orders may have used the daily budget since this one was requested.
    const policy = findPolicy(store, agent.id);
    const risk = checkOrder({
      policy,
      order: record.order,
      dailyUsedUsd: dailyNotionalUsed(store.extendedPerpsOrders, agent.id, now, record.id),
      mainnetEnabled: config.perps.mainnetEnabled
    });
    if (risk.decision === "blocked" || !policy) {
      Object.assign(record, {status: "blocked", reasons: risk.reasons, decidedAt: now.toISOString(), decidedBy: "policy"});
      return presentOrder(record, now);
    }
    Object.assign(record, {
      status: "approved",
      policyVersion: policy.version,
      network: policy.network,
      accountIndex: policy.accountIndex,
      decidedAt: now.toISOString(),
      decidedBy: getAddress(input.operatorAddress)
    });
    return presentOrder(record, now);
  });
}

/** Issue the one-time signer token for an approved order. */
export async function issuePerpsSignerToken(input: {agentId: string; caller: PerpsCaller; orderId: string; now?: Date}) {
  const secret = config.perps.signerSecret;
  assertSignerSecret(secret);
  const now = input.now ?? new Date();
  const nowSeconds = Math.floor(now.getTime() / 1000);
  return updateStore((store) => {
    const agent = callerAgent(store, input.agentId, input.caller, now);
    const record = findOrder(store, agent.id, input.orderId);
    if (record.status !== "approved") throw Object.assign(new Error(`order is ${record.status}; a signer token needs an approved order`), {status: 409});
    if (approvalExpired(record, now)) throw Object.assign(new Error("the approval for this order has expired; request the order again"), {status: 409});
    const policy = findPolicy(store, agent.id);
    if (!policy || policy.version !== record.policyVersion) {
      throw Object.assign(new Error("the agent's trading policy changed after approval; request the order again"), {status: 409});
    }
    if (policy.network === "mainnet" && !config.perps.mainnetEnabled) {
      throw Object.assign(new Error("Extended mainnet trading is disabled"), {status: 409});
    }
    if (policy.status === "paused" && !record.order.reduceOnly) {
      throw Object.assign(new Error("trading is paused for this agent"), {status: 409});
    }

    const tokenId = crypto.randomUUID();
    const exp = nowSeconds + config.perps.signerTokenTtlSeconds;
    const token = issueSignerToken({
      v: 1,
      tid: tokenId,
      oid: record.id,
      aid: agent.id,
      net: record.network,
      acct: record.accountIndex,
      order: record.order,
      oh: record.orderHash,
      iat: nowSeconds,
      exp
    }, secret);
    Object.assign(record, {
      status: "token_issued",
      tokenId,
      tokenIssuedAt: now.toISOString(),
      tokenExpiresAt: new Date(exp * 1000).toISOString()
    });
    return {token, tokenId, expiresAt: exp, order: presentOrder(record, now)};
  });
}

/** The signer reports what happened to a token's order. Authenticated by HMAC. */
export async function recordSignerReport(input: {body: Record<string, unknown>; signature: string | undefined; now?: Date}) {
  const now = input.now ?? new Date();
  verifyReportSignature(input.body, input.signature, config.perps.signerSecret, Math.floor(now.getTime() / 1000));
  const {tokenId, orderId, status} = input.body;
  if (typeof tokenId !== "string" || typeof orderId !== "string") throw new PerpsInputError("tokenId and orderId are required");
  if (status !== "submitted" && status !== "failed") throw new PerpsInputError("status must be submitted or failed");
  const externalOrderId = typeof input.body.externalOrderId === "string" ? input.body.externalOrderId.slice(0, 128) : null;
  const error = typeof input.body.error === "string" ? input.body.error.slice(0, 500) : null;
  return updateStore((store) => {
    const record = store.extendedPerpsOrders.find((item) => item.id === orderId);
    if (!record || record.tokenId !== tokenId) throw Object.assign(new Error("order not found for this token"), {status: 404});
    if (record.status !== "token_issued") throw Object.assign(new Error(`order is already ${record.status}`), {status: 409});
    Object.assign(record, {status, externalOrderId, signerError: status === "failed" ? error : null, reportedAt: now.toISOString()});
    if (status === "failed") {
      pushNotification(store, {
        operatorAddress: record.operatorAddress,
        kind: "agent",
        title: "Perps order failed on Extended",
        detail: `${record.agentId}: ${record.order.market} ${record.order.side}${error ? `: ${error}` : ""}`,
        actionHref: "/perps"
      });
    }
    return presentOrder(record, now);
  });
}

// ---------------------------------------------------------------------------
// Agent-key requests
// ---------------------------------------------------------------------------

export function agentPerpsRequestTypedData(message: AgentPerpsRequestMessage) {
  return {domain: NEXORA_AGENT_DOMAIN, types: agentPerpsRequestTypes, primaryType: "AgentPerpsRequest" as const, message};
}

/**
 * Verify an agent-key request (header x-nexora-agent-auth: base64url JSON
 * {message, signature}). Checks the action, subject, expiry and the key's
 * registration, then consumes the nonce so the request cannot be replayed.
 */
export async function verifyAgentPerpsRequest(input: {
  header: string;
  agentId: string;
  action: AgentPerpsAction;
  subject: string;
  now?: Date;
}): Promise<PerpsCaller> {
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  let parsed: {message?: Record<string, unknown>; signature?: unknown};
  try {
    parsed = JSON.parse(Buffer.from(input.header, "base64url").toString("utf8"));
  } catch {
    throw agentAuthError("agent_auth_malformed", "x-nexora-agent-auth is not base64url JSON");
  }
  const message = parsed.message ?? {};
  const signature = parsed.signature;
  if (
    typeof message.agentId !== "string" || typeof message.action !== "string" || typeof message.subject !== "string"
    || typeof message.nonce !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(message.nonce)
    || typeof message.expiresAt !== "number" || !Number.isSafeInteger(message.expiresAt)
    || typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)
  ) {
    throw agentAuthError("agent_auth_malformed", "agent request message or signature is malformed");
  }
  if (message.agentId !== input.agentId || message.action !== input.action || message.subject.toLowerCase() !== input.subject.toLowerCase()) {
    throw agentAuthError("agent_auth_mismatch", "agent request does not match this call");
  }
  if (message.expiresAt <= nowSeconds) throw agentAuthError("agent_auth_expired", "agent request has expired");
  if (message.expiresAt - nowSeconds > AGENT_PERPS_REQUEST_MAX_TTL_SECONDS) {
    throw agentAuthError("agent_auth_ttl_too_long", `agent request may be valid for at most ${AGENT_PERPS_REQUEST_MAX_TTL_SECONDS} seconds`);
  }
  const typed = agentPerpsRequestTypedData(message as unknown as AgentPerpsRequestMessage);
  let signer: string;
  try {
    signer = await recoverTypedDataAddress({...typed, message: {...typed.message, expiresAt: BigInt(message.expiresAt)}, signature: signature as Hex} as never);
  } catch {
    throw agentAuthError("agent_auth_bad_signature", "agent request signature is invalid");
  }
  const store = await readStore();
  const credential = store.agentCredentials.find(
    (item) => item.agentId === input.agentId && sameAddress(item.agentKey, signer) && !item.revokedAt && item.expiresAt > nowSeconds
  );
  if (!credential) throw agentAuthError("agent_key_unknown", "agent request was not signed by an active agent key for this agent");
  try {
    await claimSpendEnvelopeNonce({agentKey: signer, nonce: message.nonce, expiresAt: message.expiresAt, nowSeconds});
  } catch (error) {
    if (error instanceof SpendEnvelopeReplayError) throw agentAuthError("agent_auth_replayed", "agent request nonce was already used");
    throw error;
  }
  return {kind: "agent", agentKey: getAddress(signer)};
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function presentOrder(record: ExtendedPerpsOrderRecord, now: Date) {
  const tokenExpired = record.status === "token_issued" && record.tokenExpiresAt !== null && Date.parse(record.tokenExpiresAt) <= now.getTime();
  const approvalLapsed = (record.status === "pending_approval" || record.status === "approved") && approvalExpired(record, now);
  return {...record, tokenExpired, approvalLapsed};
}

function approvalExpired(record: ExtendedPerpsOrderRecord, now: Date) {
  return record.approvalExpiresAt !== null && Date.parse(record.approvalExpiresAt) <= now.getTime();
}

function findPolicy(store: StoreShape, agentId: string) {
  return store.extendedPerpsPolicies.find((item) => item.agentId === agentId) ?? null;
}

function findOrder(store: StoreShape, agentId: string, orderId: string) {
  const record = store.extendedPerpsOrders.find((item) => item.id === orderId && item.agentId === agentId);
  if (!record) throw Object.assign(new Error("perps order not found"), {status: 404});
  return record;
}

function callerAgent(store: StoreShape, agentId: string, caller: PerpsCaller, now: Date) {
  if (caller.kind === "operator") return operatorAgent(store, agentId, caller.operatorAddress);
  const agent = store.agents.find((item) => isVisibleAgent(item) && item.id === agentId);
  if (!agent) throw Object.assign(new Error("agent not found"), {status: 404});
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const active = store.agentCredentials.some(
    (item) => item.agentId === agentId && sameAddress(item.agentKey, caller.agentKey) && !item.revokedAt && item.expiresAt > nowSeconds
  );
  if (!active) throw agentAuthError("agent_key_unknown", "agent key is not active for this agent");
  return agent;
}

function operatorAgent(store: StoreShape, agentId: string, operatorAddress: string) {
  const agent = store.agents.find((item) => isVisibleAgent(item) && item.id === agentId);
  if (!agent) throw Object.assign(new Error("agent not found"), {status: 404});
  if (!sameAddress(agent.operatorAddress, operatorAddress)) {
    throw Object.assign(new Error("agent does not belong to this operator"), {status: 403});
  }
  return agent;
}

function agentAuthError(code: string, message: string) {
  const error = new SignerTokenError(code, message);
  error.status = 403;
  return error;
}

function sameAddress(a: string, b: string) {
  return isAddress(a) && isAddress(b) && a.toLowerCase() === b.toLowerCase();
}
