// HTTP routes for agent trading on Extended. Design: docs/perps-agent-trading.md.
//
// Every operator route needs the operator's signed wallet session through the
// strict assertAuthenticatedTokenAddress, so none of them work unauthenticated,
// even with the local-development NEXORA_ALLOW_UNSIGNED_AUTH opt-out on.
// Agents act with their registered agent key (header x-nexora-agent-auth);
// the signer reports results with an HMAC (header x-nexora-signer-signature).

import {getAddress, isAddress} from "viem";
import {assertAuthenticatedTokenAddress} from "../../security.js";
import {PerpsInputError} from "./policy.js";
import {
  agentPerpsStatus,
  checkPerpsOrder,
  decidePerpsOrder,
  issuePerpsSignerToken,
  operatorPerpsSummary,
  perpsConfig,
  recordSignerReport,
  setPerpsPolicyStatus,
  submitPerpsOrder,
  upsertPerpsPolicy,
  verifyAgentPerpsRequest,
  type PerpsCaller
} from "./service.js";
import {orderHash, SignerTokenError} from "./signer-token.js";
import {parseOrder} from "./policy.js";

type Auth = Parameters<typeof assertAuthenticatedTokenAddress>[0];

export type PerpsRouteContext = {
  method: string;
  path: string;
  url: URL;
  body: Record<string, unknown>;
  auth: Auth;
  header: (name: string) => string | undefined;
};

export type PerpsRouteResponse = {status: number; body: unknown};

const AGENT_ROUTE = /^\/api\/agents\/([^/]+)\/perps(?:\/(policy|pause|resume|check|orders)(?:\/([A-Za-z0-9_-]+)\/(approve|reject|signer-token))?)?$/;

/** Returns null when the path is not a perps route. */
export async function handleExtendedPerpsRoute(ctx: PerpsRouteContext): Promise<PerpsRouteResponse | null> {
  try {
    return await route(ctx);
  } catch (error) {
    if (error instanceof SignerTokenError) return {status: error.status, body: {error: error.message, code: error.code}};
    if (error instanceof PerpsInputError) return {status: 400, body: {error: error.message}};
    throw error;
  }
}

async function route(ctx: PerpsRouteContext): Promise<PerpsRouteResponse | null> {
  const {method, path, url, body} = ctx;

  if (method === "GET" && path === "/api/perps/config") return ok(perpsConfig());

  if (method === "GET" && path === "/api/perps/agents") {
    const operatorAddress = operator(ctx, url.searchParams.get("operatorAddress"));
    return ok(await operatorPerpsSummary(operatorAddress));
  }

  if (method === "POST" && path === "/api/perps/signer/report") {
    return ok(await recordSignerReport({body, signature: ctx.header("x-nexora-signer-signature")}));
  }

  const match = path.match(AGENT_ROUTE);
  if (!match) return null;
  const agentId = decodeURIComponent(match[1]);
  const section = match[2] ?? "";
  const orderId = match[3];
  const orderAction = match[4];

  if (method === "GET" && section === "") {
    return ok(await agentPerpsStatus({agentId, operatorAddress: operator(ctx, url.searchParams.get("operatorAddress"))}));
  }
  if (method !== "POST") return null;

  if (section === "policy") {
    return ok(await upsertPerpsPolicy({agentId, operatorAddress: operator(ctx, body.operatorAddress), policy: body.policy}));
  }
  if (section === "pause" || section === "resume") {
    return ok(await setPerpsPolicyStatus({
      agentId,
      operatorAddress: operator(ctx, body.operatorAddress),
      status: section === "pause" ? "paused" : "active"
    }));
  }
  if (section === "check") {
    return ok(await checkPerpsOrder({agentId, operatorAddress: operator(ctx, body.operatorAddress), order: body.order}));
  }
  if (section === "orders" && !orderId) {
    // The order is parsed first so an agent signs the hash of exactly the
    // canonical order Nexora will record.
    const caller = await callerFor(ctx, agentId, "submit_order", () => orderHash(parseOrder(body.order)));
    return {status: 201, body: await submitPerpsOrder({agentId, caller, order: body.order})};
  }
  if (section === "orders" && orderId && (orderAction === "approve" || orderAction === "reject")) {
    return ok(await decidePerpsOrder({agentId, operatorAddress: operator(ctx, body.operatorAddress), orderId, decision: orderAction}));
  }
  if (section === "orders" && orderId && orderAction === "signer-token") {
    const caller = await callerFor(ctx, agentId, "signer_token", () => orderId);
    return ok(await issuePerpsSignerToken({agentId, caller, orderId}));
  }
  return null;
}

async function callerFor(ctx: PerpsRouteContext, agentId: string, action: "submit_order" | "signer_token", subject: () => string): Promise<PerpsCaller> {
  const agentAuth = ctx.header("x-nexora-agent-auth");
  if (agentAuth) return verifyAgentPerpsRequest({header: agentAuth, agentId, action, subject: subject()});
  return {kind: "operator", operatorAddress: operator(ctx, ctx.body.operatorAddress)};
}

function operator(ctx: PerpsRouteContext, value: unknown) {
  if (typeof value !== "string" || !isAddress(value)) throw new PerpsInputError("operatorAddress is required");
  const operatorAddress = getAddress(value);
  assertAuthenticatedTokenAddress(ctx.auth, operatorAddress, "operatorAddress");
  return operatorAddress;
}

function ok(body: unknown): PerpsRouteResponse {
  return {status: 200, body};
}
