// Shared wallet session for operator routes.
//
// The backend enforces signed wallet auth by default: operator routes need a
// bearer token issued for a signature over a one-time nonce. This module
// keeps one session per connected wallet (sessionStorage, until the token
// expires) and asks the wallet to sign only when a route actually requires it.

type SessionSigner = {
  address: string;
  signMessage: (message: string) => Promise<string>;
};

const STORAGE_PREFIX = "nexora:auth-session:";
const EXPIRY_MARGIN_SECONDS = 60;
const API_URL = (import.meta.env.VITE_NEXORA_API_URL ?? "").trim().replace(/\/+$/, "");

let signer: SessionSigner | null = null;
const inFlight = new Map<string, Promise<string>>();

/** Registered by WalletSessionBridge whenever the connected wallet changes. */
export function setSessionSigner(next: SessionSigner | null) {
  signer = next;
}

export function hasSessionSigner() {
  return signer !== null;
}

/** A still-valid token for the connected wallet, without prompting. */
export function currentSessionToken(): string | null {
  if (!signer) return null;
  return readToken(signer.address);
}

/** Return a valid token for the connected wallet, asking it to sign if needed. */
export async function ensureSessionToken(): Promise<string | null> {
  if (!signer) return null;
  const cached = readToken(signer.address);
  if (cached) return cached;
  const key = signer.address.toLowerCase();
  const pending = inFlight.get(key);
  if (pending) return pending;
  const active = signer;
  const promise = signIn(active).finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}

/** True when the backend rejected a request for a missing or wrong wallet session. */
export function isAuthRequiredMessage(message: string) {
  return /authentication required/i.test(message);
}

async function signIn(active: SessionSigner) {
  // Raw fetch: these two calls must never recurse into the auth retry path.
  const {nonce} = await postJson<{nonce: string}>("/api/auth/nonce", {address: active.address});
  const signature = await active.signMessage(nonce);
  const {token} = await postJson<{token: string}>("/api/auth/verify", {address: active.address, nonce, signature});
  try {
    window.sessionStorage.setItem(STORAGE_PREFIX + active.address.toLowerCase(), token);
  } catch {
    // Not cached; the next protected call signs again.
  }
  return token;
}

function readToken(address: string) {
  let token: string | null = null;
  try {
    token = window.sessionStorage.getItem(STORAGE_PREFIX + address.toLowerCase());
  } catch {
    return null;
  }
  if (!token) return null;
  const exp = tokenExpiry(token);
  if (!exp || exp - EXPIRY_MARGIN_SECONDS <= Math.floor(Date.now() / 1000)) return null;
  return token;
}

function tokenExpiry(token: string) {
  try {
    const payload = token.split(".")[0] ?? "";
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "="));
    const exp = (JSON.parse(json) as {exp?: unknown}).exp;
    return typeof exp === "number" ? exp : null;
  } catch {
    return null;
  }
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: {"content-type": "application/json"},
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({})) as T & {error?: unknown};
  if (!response.ok) {
    throw new Error(typeof data.error === "string" && data.error ? data.error : "Wallet sign-in failed. Try again.");
  }
  return data;
}
