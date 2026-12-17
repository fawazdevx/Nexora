// Signer tokens: one-time, short-lived authorizations for the operator's perps
// signer (sdk/perps-signer) to sign and submit one approved order on Extended.
//
// Format: "nxps1.<payload>.<mac>", where payload is base64url(JSON) and mac is
// base64url(HMAC-SHA256(secret, "nxps1." + payload)). The secret is shared
// between Nexora and the signer only (NEXORA_PERPS_SIGNER_SECRET). It is not a
// trading key: the Stark key and Extended API key stay inside the signer.
//
// The Python signer reproduces canonicalJson and orderHash exactly; the shared
// vectors in sdk/perps-signer/tests/vectors/signer-token.json prove it.

import {createHash, createHmac, timingSafeEqual} from "node:crypto";
import type {ExtendedPerpsNetwork, ExtendedPerpsOrder} from "../../store.js";

export const SIGNER_TOKEN_PREFIX = "nxps1";
export const MIN_SIGNER_SECRET_LENGTH = 32;
const REPORT_MAX_SKEW_SECONDS = 300;

export type SignerTokenPayload = {
  v: 1;
  tid: string;
  oid: string;
  aid: string;
  net: ExtendedPerpsNetwork;
  acct: number | null;
  order: ExtendedPerpsOrder;
  oh: string;
  iat: number;
  exp: number;
};

export class SignerTokenError extends Error {
  status = 401;
  constructor(public code: string, message: string) {
    super(message);
  }
}

/** JSON with sorted keys and no whitespace. Values are strings, booleans, integers or null. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("canonicalJson supports integers only");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  throw new Error(`canonicalJson cannot encode ${typeof value}`);
}

export function orderHash(order: ExtendedPerpsOrder) {
  return `0x${createHash("sha256").update(canonicalJson(order), "utf8").digest("hex")}`;
}

export function assertSignerSecret(secret: string) {
  if (secret.length < MIN_SIGNER_SECRET_LENGTH) {
    throw Object.assign(new Error("the perps signer is not configured (NEXORA_PERPS_SIGNER_SECRET must be at least 32 characters)"), {status: 503});
  }
}

export function issueSignerToken(payload: SignerTokenPayload, secret: string) {
  assertSignerSecret(secret);
  const body = base64url(Buffer.from(canonicalJson(payload), "utf8"));
  const signingInput = `${SIGNER_TOKEN_PREFIX}.${body}`;
  return `${signingInput}.${base64url(mac(secret, signingInput))}`;
}

/** Mirror of the signer's verification; used by tests and the shared vectors. */
export function verifySignerToken(token: string, secret: string, nowSeconds: number): SignerTokenPayload {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== SIGNER_TOKEN_PREFIX) throw new SignerTokenError("token_malformed", "signer token is malformed");
  const signingInput = `${parts[0]}.${parts[1]}`;
  const expected = mac(secret, signingInput);
  const given = Buffer.from(parts[2], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new SignerTokenError("token_bad_signature", "signer token signature is invalid");
  let payload: SignerTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new SignerTokenError("token_malformed", "signer token payload is not JSON");
  }
  if (payload.v !== 1) throw new SignerTokenError("token_malformed", "unsupported signer token version");
  if (payload.exp <= nowSeconds) throw new SignerTokenError("token_expired", "signer token has expired");
  if (orderHash(payload.order) !== payload.oh) throw new SignerTokenError("token_order_mismatch", "signer token order does not match its hash");
  return payload;
}

/** Signature the signer puts on its status report: hex HMAC over "report." + canonicalJson(body). */
export function reportSignature(body: Record<string, unknown>, secret: string) {
  return mac(secret, `report.${canonicalJson(body)}`).toString("hex");
}

export function verifyReportSignature(body: Record<string, unknown>, signature: string | undefined, secret: string, nowSeconds: number) {
  assertSignerSecret(secret);
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) throw new SignerTokenError("report_bad_signature", "signer report signature is missing");
  const expected = Buffer.from(reportSignature(body, secret), "hex");
  const given = Buffer.from(signature, "hex");
  if (!timingSafeEqual(given, expected)) throw new SignerTokenError("report_bad_signature", "signer report signature is invalid");
  const ts = Number(body.ts);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSeconds - ts) > REPORT_MAX_SKEW_SECONDS) {
    throw new SignerTokenError("report_stale", "signer report timestamp is outside the allowed window");
  }
}

function mac(secret: string, input: string) {
  return createHmac("sha256", secret).update(input, "utf8").digest();
}

function base64url(value: Buffer) {
  return value.toString("base64url");
}
