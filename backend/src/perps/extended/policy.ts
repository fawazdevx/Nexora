// Extended trading policy: input validation and the pure order risk check.
// Design: docs/perps-agent-trading.md.
//
// Nothing here talks to Extended or holds keys. The risk check decides whether
// an order is blocked, needs the operator's approval, or is approved
// automatically, using only the agent's policy and its recent order history.

import type {
  ExtendedPerpsNetwork,
  ExtendedPerpsOrder,
  ExtendedPerpsOrderRecord,
  ExtendedPerpsOrderType,
  ExtendedPerpsPolicyRecord,
  ExtendedPerpsReason
} from "../../store.js";

export const EXTENDED_ORDER_TYPES: ExtendedPerpsOrderType[] = ["LIMIT", "MARKET"];
export const EXTENDED_MAX_LEVERAGE = 50;
export const EXTENDED_MAX_MARKETS = 50;
export const EXTENDED_MAX_NOTIONAL_USD = 10_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Orders that count toward the daily notional limit. Pending orders count too,
// so a burst of pending requests cannot exceed the limit once approved.
const COUNTED_STATUSES = new Set(["pending_approval", "approved", "token_issued", "submitted"]);

export class PerpsInputError extends Error {
  status = 400;
}

export type PolicyInput = Omit<ExtendedPerpsPolicyRecord, "agentId" | "operatorAddress" | "status" | "version" | "createdAt" | "updatedAt">;

export type RiskDecision = "auto_approved" | "needs_approval" | "blocked";

export type RiskResult = {
  decision: RiskDecision;
  reasons: ExtendedPerpsReason[];
  notionalUsd: number;
  dailyUsedUsd: number;
};

export function parsePolicyInput(value: unknown, mainnetEnabled: boolean): PolicyInput {
  const body = record(value);
  const network = body.network ?? "testnet";
  if (network !== "testnet" && network !== "mainnet") throw new PerpsInputError("network must be testnet or mainnet");
  if (network === "mainnet" && !mainnetEnabled) {
    throw new PerpsInputError("Extended mainnet trading is disabled (NEXORA_PERPS_MAINNET_ENABLED)");
  }

  const allowedMarkets = stringList(body.allowedMarkets, "allowedMarkets").map(normalizeMarket);
  if (allowedMarkets.length === 0) throw new PerpsInputError("allowedMarkets needs at least one market");
  if (allowedMarkets.length > EXTENDED_MAX_MARKETS) throw new PerpsInputError(`allowedMarkets allows at most ${EXTENDED_MAX_MARKETS} markets`);

  const orderTypes = body.allowedOrderTypes === undefined ? ["LIMIT"] : stringList(body.allowedOrderTypes, "allowedOrderTypes");
  const allowedOrderTypes = [...new Set(orderTypes.map((item) => item.toUpperCase()))];
  if (allowedOrderTypes.length === 0 || allowedOrderTypes.some((item) => !EXTENDED_ORDER_TYPES.includes(item as ExtendedPerpsOrderType))) {
    throw new PerpsInputError("allowedOrderTypes must contain LIMIT and/or MARKET");
  }

  const maxOrderNotionalUsd = amount(body.maxOrderNotionalUsd, "maxOrderNotionalUsd", {positive: true});
  const dailyNotionalLimitUsd = amount(body.dailyNotionalLimitUsd, "dailyNotionalLimitUsd", {positive: true});
  if (dailyNotionalLimitUsd < maxOrderNotionalUsd) throw new PerpsInputError("dailyNotionalLimitUsd must be at least maxOrderNotionalUsd");
  const autoApproveUpToUsd = amount(body.autoApproveUpToUsd ?? 0, "autoApproveUpToUsd", {positive: false});
  if (autoApproveUpToUsd > maxOrderNotionalUsd) throw new PerpsInputError("autoApproveUpToUsd cannot exceed maxOrderNotionalUsd");

  const maxLeverage = Number(body.maxLeverage);
  if (!Number.isInteger(maxLeverage) || maxLeverage < 1 || maxLeverage > EXTENDED_MAX_LEVERAGE) {
    throw new PerpsInputError(`maxLeverage must be a whole number from 1 to ${EXTENDED_MAX_LEVERAGE}`);
  }

  let accountIndex: number | null = null;
  if (body.accountIndex !== undefined && body.accountIndex !== null && body.accountIndex !== "") {
    accountIndex = Number(body.accountIndex);
    // Extended: account 0 is the main account, 1-9 are sub-accounts.
    if (!Number.isInteger(accountIndex) || accountIndex < 0 || accountIndex > 9) throw new PerpsInputError("accountIndex must be 0 to 9");
  }

  return {
    network,
    allowedMarkets: [...new Set(allowedMarkets)],
    allowedOrderTypes: allowedOrderTypes as ExtendedPerpsOrderType[],
    maxOrderNotionalUsd,
    dailyNotionalLimitUsd,
    maxLeverage,
    autoApproveUpToUsd,
    subAccountLabel: metadataText(body.subAccountLabel, "subAccountLabel", 64),
    accountIndex,
    notes: metadataText(body.notes, "notes", 500)
  };
}

export function parseOrder(value: unknown): ExtendedPerpsOrder {
  const body = record(value);
  const market = normalizeMarket(requiredString(body.market, "order.market"));
  const side = requiredString(body.side, "order.side").toUpperCase();
  if (side !== "BUY" && side !== "SELL") throw new PerpsInputError("order.side must be BUY or SELL");
  const type = requiredString(body.type ?? "LIMIT", "order.type").toUpperCase();
  if (!EXTENDED_ORDER_TYPES.includes(type as ExtendedPerpsOrderType)) throw new PerpsInputError("order.type must be LIMIT or MARKET");
  const qty = decimal(body.qty, "order.qty");
  // MARKET orders still carry a price: the worst price the agent accepts. It
  // bounds the notional, and Extended requires a price on every order.
  const price = decimal(body.price, "order.price");
  const leverage = Number(body.leverage ?? 1);
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > EXTENDED_MAX_LEVERAGE) {
    throw new PerpsInputError(`order.leverage must be a whole number from 1 to ${EXTENDED_MAX_LEVERAGE}`);
  }
  const timeInForce = requiredString(body.timeInForce ?? (type === "MARKET" ? "IOC" : "GTT"), "order.timeInForce").toUpperCase();
  if (timeInForce !== "GTT" && timeInForce !== "IOC" && timeInForce !== "FOK") throw new PerpsInputError("order.timeInForce must be GTT, IOC or FOK");
  if (type === "MARKET" && timeInForce === "GTT") throw new PerpsInputError("MARKET orders must be IOC or FOK");
  const postOnly = body.postOnly === true;
  if (postOnly && type !== "LIMIT") throw new PerpsInputError("order.postOnly is only valid for LIMIT orders");
  const clientOrderId = body.clientOrderId === undefined || body.clientOrderId === null || body.clientOrderId === ""
    ? crypto.randomUUID()
    : requiredString(body.clientOrderId, "order.clientOrderId");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(clientOrderId)) throw new PerpsInputError("order.clientOrderId must be 1-64 letters, digits, _ or -");

  return {market, side, type: type as ExtendedPerpsOrderType, qty, price, leverage, reduceOnly: body.reduceOnly === true, postOnly, timeInForce, clientOrderId};
}

/** qty * price in USD, from the decimal strings, rounded to cents. */
export function orderNotionalUsd(order: Pick<ExtendedPerpsOrder, "qty" | "price">) {
  const scale = 10n ** 9n;
  const product = toScaled(order.qty, scale) * toScaled(order.price, scale);
  // product has 18 decimals; keep cents.
  const cents = (product + 5n * 10n ** 15n) / 10n ** 16n;
  return Number(cents) / 100;
}

export function dailyNotionalUsed(orders: ExtendedPerpsOrderRecord[], agentId: string, now: Date, excludeOrderId?: string) {
  const since = now.getTime() - DAY_MS;
  const cents = orders
    .filter((item) => item.agentId === agentId && item.id !== excludeOrderId && COUNTED_STATUSES.has(item.status) && Date.parse(item.createdAt) > since)
    .reduce((sum, item) => sum + Math.round(item.notionalUsd * 100), 0);
  return cents / 100;
}

export function checkOrder(input: {
  policy: ExtendedPerpsPolicyRecord | null;
  order: ExtendedPerpsOrder;
  dailyUsedUsd: number;
  mainnetEnabled: boolean;
}): RiskResult {
  const {policy, order} = input;
  const notionalUsd = orderNotionalUsd(order);
  const result = (decision: RiskDecision, reasons: ExtendedPerpsReason[]): RiskResult => ({decision, reasons, notionalUsd, dailyUsedUsd: input.dailyUsedUsd});

  if (!policy) return result("blocked", [{code: "no_policy", message: "This agent has no Extended trading policy."}]);

  const blocks: ExtendedPerpsReason[] = [];
  if (policy.network === "mainnet" && !input.mainnetEnabled) {
    blocks.push({code: "network_disabled", message: "Extended mainnet trading is disabled on this Nexora deployment."});
  }
  if (policy.status === "paused" && !order.reduceOnly) {
    blocks.push({code: "policy_paused", message: "Trading is paused for this agent. Only reduce-only orders can be requested."});
  }
  if (!policy.allowedMarkets.includes(order.market)) {
    blocks.push({code: "market_not_allowed", message: `${order.market} is not in the agent's allowed markets.`});
  }
  if (!policy.allowedOrderTypes.includes(order.type)) {
    blocks.push({code: "order_type_not_allowed", message: `${order.type} orders are not allowed for this agent.`});
  }
  if (order.leverage > policy.maxLeverage) {
    blocks.push({code: "leverage_exceeded", message: `Leverage ${order.leverage}x is above the ${policy.maxLeverage}x limit.`});
  }
  if (notionalUsd > policy.maxOrderNotionalUsd) {
    blocks.push({code: "order_notional_exceeded", message: `Order notional $${notionalUsd} is above the $${policy.maxOrderNotionalUsd} per-order limit.`});
  }
  if (input.dailyUsedUsd + notionalUsd > policy.dailyNotionalLimitUsd) {
    blocks.push({
      code: "daily_notional_exceeded",
      message: `Order would bring today's notional to $${round2(input.dailyUsedUsd + notionalUsd)}, above the $${policy.dailyNotionalLimitUsd} daily limit.`
    });
  }
  if (blocks.length > 0) return result("blocked", blocks);

  const approvals: ExtendedPerpsReason[] = [];
  if (policy.status === "paused") {
    approvals.push({code: "paused_reduce_only", message: "Trading is paused; reduce-only orders need the operator's approval."});
  }
  if (notionalUsd > policy.autoApproveUpToUsd) {
    approvals.push({
      code: "above_auto_approve",
      message: policy.autoApproveUpToUsd === 0
        ? "Every order for this agent needs the operator's approval."
        : `Order notional $${notionalUsd} is above the $${policy.autoApproveUpToUsd} auto-approve limit.`
    });
  }
  return approvals.length > 0 ? result("needs_approval", approvals) : result("auto_approved", []);
}

export function isTestnet(network: ExtendedPerpsNetwork) {
  return network === "testnet";
}

function normalizeMarket(value: string) {
  const market = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}-USD$/.test(market)) throw new PerpsInputError(`market ${JSON.stringify(value)} must look like BTC-USD`);
  return market;
}

// Labels and notes are free text shown to the operator. Refuse anything that
// looks like a private key, Stark key or API key so secrets never get stored.
function metadataText(value: unknown, label: string, max: number) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new PerpsInputError(`${label} must be text`);
  const text = value.trim();
  if (text.length > max) throw new PerpsInputError(`${label} must be at most ${max} characters`);
  if (looksLikeSecret(text)) throw new PerpsInputError(`${label} looks like a key. Never store Stark keys or API keys in Nexora.`);
  return text || null;
}

export function looksLikeSecret(text: string) {
  return /(0x)?[0-9a-fA-F]{32,}/.test(text) || /-----BEGIN/.test(text);
}

function decimal(value: unknown, label: string) {
  const text = typeof value === "number" && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== "string" || !/^\d{1,12}(\.\d{1,9})?$/.test(text.trim())) {
    throw new PerpsInputError(`${label} must be a positive decimal with at most 9 decimal places`);
  }
  const trimmed = text.trim();
  if (toScaled(trimmed, 10n ** 9n) === 0n) throw new PerpsInputError(`${label} must be greater than zero`);
  // Canonical form: no leading zeros, no trailing fractional zeros.
  const [whole, fraction = ""] = trimmed.split(".");
  const cleanWhole = whole.replace(/^0+(?=\d)/, "");
  const cleanFraction = fraction.replace(/0+$/, "");
  return cleanFraction ? `${cleanWhole}.${cleanFraction}` : cleanWhole;
}

function toScaled(value: string, scale: bigint) {
  const [whole, fraction = ""] = value.split(".");
  const digits = scale.toString().length - 1;
  return BigInt(whole) * scale + BigInt((fraction + "0".repeat(digits)).slice(0, digits) || "0");
}

function amount(value: unknown, label: string, options: {positive: boolean}) {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isFinite(parsed) || parsed < 0 || parsed > EXTENDED_MAX_NOTIONAL_USD) {
    throw new PerpsInputError(`${label} must be a number from 0 to ${EXTENDED_MAX_NOTIONAL_USD}`);
  }
  if (options.positive && parsed <= 0) throw new PerpsInputError(`${label} must be greater than zero`);
  return round2(parsed);
}

function stringList(value: unknown, label: string) {
  const items = typeof value === "string" ? value.split(",") : value;
  if (!Array.isArray(items) || items.some((item) => typeof item !== "string")) throw new PerpsInputError(`${label} must be a list of text values`);
  return (items as string[]).map((item) => item.trim()).filter(Boolean);
}

function requiredString(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim()) throw new PerpsInputError(`${label} is required`);
  return value.trim();
}

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}
