// Signed spend envelopes for Nexora agents.
// Design: docs/agent-identity-and-spend-envelopes.md in the Nexora repo.
//
// An agent holds its own secp256k1 key (Nexora never sees it). The operator
// registers that key's address and signs a Mandate with their wallet; the
// agent then signs one SpendEnvelope per payment and sends it as the
// X-Nexora-Envelope header next to the x402 payment header.
//
// Like the rest of the SDK this module has no dependencies: signing goes
// through any `{signTypedData}` signer (a viem account or wallet client), and
// hashing / signature recovery are passed in by the caller (from viem).

export const NEXORA_AGENT_DOMAIN = {name: "Nexora Agent Payments", version: "1"} as const;

export const ENVELOPE_HEADER = "X-Nexora-Envelope";

// Envelopes may be valid for at most 10 minutes.
export const ENVELOPE_MAX_TTL_SECONDS = 600;

export const AGENT_REGISTRATION_TYPES = {
  AgentRegistration: [
    {name: "agentId", type: "string"},
    {name: "agentKey", type: "address"},
    {name: "expiresAt", type: "uint64"},
    {name: "nonce", type: "bytes32"}
  ]
} as const;

export const MANDATE_TYPES = {
  Mandate: [
    {name: "agentId", type: "string"},
    {name: "agentKey", type: "address"},
    {name: "maxPerTxUsdc", type: "uint256"},
    {name: "dailyLimitUsdc", type: "uint256"},
    {name: "allowedServices", type: "string[]"},
    {name: "allowedRecipients", type: "address[]"},
    {name: "chainIds", type: "uint256[]"},
    {name: "validFrom", type: "uint64"},
    {name: "validUntil", type: "uint64"},
    {name: "version", type: "uint64"}
  ]
} as const;

export const SPEND_ENVELOPE_TYPES = {
  SpendEnvelope: [
    {name: "mandateHash", type: "bytes32"},
    {name: "serviceId", type: "string"},
    {name: "recipient", type: "address"},
    {name: "amountAtomic", type: "uint256"},
    {name: "asset", type: "address"},
    {name: "chainId", type: "uint256"},
    {name: "requestHash", type: "bytes32"},
    {name: "nonce", type: "bytes32"},
    {name: "expiresAt", type: "uint64"}
  ]
} as const;

type Hex = `0x${string}`;

// Amounts are USDC atomic units as decimal strings; times are unix seconds.
export type MandateMessage = {
  agentId: string;
  agentKey: string;
  maxPerTxUsdc: string;
  dailyLimitUsdc: string;
  allowedServices: string[];
  allowedRecipients: string[];
  chainIds: number[];
  validFrom: number;
  validUntil: number;
  version: number;
};

export type SpendEnvelope = {
  mandateHash: string;
  serviceId: string;
  recipient: string;
  amountAtomic: string;
  asset: string;
  chainId: number;
  requestHash: string;
  nonce: string;
  expiresAt: number;
};

export type SignedSpendEnvelope = {
  envelope: SpendEnvelope;
  signature: string;
};

export type TypedDataSigner = {
  signTypedData(args: {
    domain: typeof NEXORA_AGENT_DOMAIN;
    types: typeof SPEND_ENVELOPE_TYPES;
    primaryType: "SpendEnvelope";
    message: SpendEnvelope;
  }): Promise<string>;
};

// Crypto functions from viem (`hashStruct`, `keccak256`, `encodeAbiParameters`,
// `recoverTypedDataAddress`). Only the ones a helper needs are required.
export type EnvelopeCrypto = {
  hashStruct?: (args: {data: never; primaryType: string; types: never}) => Hex;
  keccak256?: (value: Uint8Array | Hex) => Hex;
  encodeAbiParameters?: (params: readonly {type: string}[], values: readonly unknown[]) => Hex;
  recoverTypedDataAddress?: (args: never) => Promise<string>;
};

export function spendEnvelopeTypedData(envelope: SpendEnvelope) {
  return {domain: NEXORA_AGENT_DOMAIN, types: SPEND_ENVELOPE_TYPES, primaryType: "SpendEnvelope" as const, message: envelope};
}

export function mandateTypedData(mandate: MandateMessage) {
  return {domain: NEXORA_AGENT_DOMAIN, types: MANDATE_TYPES, primaryType: "Mandate" as const, message: mandate};
}

export function createSpendEnvelope(input: {
  mandateHash: string;
  serviceId?: string;
  recipient: string;
  amountAtomic: string | bigint;
  asset: string;
  chainId: number;
  requestHash: string;
  ttlSeconds?: number;
  now?: Date;
  nonce?: string;
}): SpendEnvelope {
  const ttl = input.ttlSeconds ?? 300;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > ENVELOPE_MAX_TTL_SECONDS) {
    throw new Error(`ttlSeconds must be between 1 and ${ENVELOPE_MAX_TTL_SECONDS}`);
  }
  assertBytes32(input.mandateHash, "mandateHash");
  assertBytes32(input.requestHash, "requestHash");
  assertAddress(input.recipient, "recipient");
  assertAddress(input.asset, "asset");
  const amountAtomic = String(input.amountAtomic);
  if (!/^\d+$/.test(amountAtomic) || BigInt(amountAtomic) <= 0n) throw new Error("amountAtomic must be a positive integer");
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const nonce = input.nonce ?? randomBytes32();
  assertBytes32(nonce, "nonce");
  return {
    mandateHash: input.mandateHash,
    serviceId: input.serviceId ?? "",
    recipient: input.recipient,
    amountAtomic,
    asset: input.asset,
    chainId: input.chainId,
    requestHash: input.requestHash,
    nonce,
    expiresAt: nowSeconds + ttl
  };
}

export async function signSpendEnvelope(envelope: SpendEnvelope, signer: TypedDataSigner): Promise<SignedSpendEnvelope> {
  const signature = await signer.signTypedData(spendEnvelopeTypedData(envelope));
  return {envelope, signature};
}

export function encodeEnvelopeHeader(signed: SignedSpendEnvelope) {
  return base64UrlEncode(JSON.stringify({envelope: signed.envelope, signature: signed.signature}));
}

export function parseEnvelopeHeader(value: string | null | undefined): SignedSpendEnvelope | null {
  if (!value || !value.trim()) return null;
  const raw = value.trim();
  const json = raw.startsWith("{") ? raw : base64UrlDecode(raw);
  const parsed = JSON.parse(json) as SignedSpendEnvelope;
  if (!parsed || typeof parsed !== "object" || !parsed.envelope || typeof parsed.signature !== "string") {
    throw new Error("X-Nexora-Envelope is malformed");
  }
  return parsed;
}

// requestHash for a payment made through an x402 facilitator:
// keccak256(abi.encode(keccak256(resource), authorizationNonce)).
// `resource` is the accepted payment requirements' resource (its url for x402
// v2), and `authorizationNonce` is the EIP-3009 authorization nonce.
// For Nexora's /api/x402/authorize route, use that request's own requestHash.
export function requestHashForPayment(
  input: {resource: string; authorizationNonce: string},
  crypto: Required<Pick<EnvelopeCrypto, "keccak256" | "encodeAbiParameters">>
): Hex {
  assertBytes32(input.authorizationNonce, "authorizationNonce");
  const resourceHash = crypto.keccak256(new TextEncoder().encode(input.resource));
  return crypto.keccak256(
    crypto.encodeAbiParameters([{type: "bytes32"}, {type: "bytes32"}], [resourceHash, input.authorizationNonce])
  );
}

export function hashMandate(mandate: MandateMessage, crypto: Required<Pick<EnvelopeCrypto, "hashStruct">>): Hex {
  return crypto.hashStruct({data: mandate as never, primaryType: "Mandate", types: MANDATE_TYPES as never});
}

export function hashSpendEnvelope(envelope: SpendEnvelope, crypto: Required<Pick<EnvelopeCrypto, "hashStruct">>): Hex {
  return crypto.hashStruct({data: envelope as never, primaryType: "SpendEnvelope", types: SPEND_ENVELOPE_TYPES as never});
}

export type EnvelopeVerification =
  | {valid: true; signer: string}
  | {valid: false; reason: string};

// Stateless checks a seller or agent can run locally: signature, expiry and
// the payment match. Mandate status, key revocation, replay and the operator's
// policy can only be checked by the Nexora facilitator.
export async function verifySpendEnvelope(
  signed: SignedSpendEnvelope,
  options: {
    agentKey: string;
    expected?: Partial<Pick<SpendEnvelope, "serviceId" | "recipient" | "amountAtomic" | "asset" | "chainId" | "requestHash">>;
    now?: Date;
  },
  crypto: Required<Pick<EnvelopeCrypto, "recoverTypedDataAddress">>
): Promise<EnvelopeVerification> {
  const envelope = signed.envelope;
  let signer: string;
  try {
    signer = await crypto.recoverTypedDataAddress({...spendEnvelopeTypedData(envelope), signature: signed.signature} as never);
  } catch {
    return {valid: false, reason: "envelope_bad_signature"};
  }
  if (signer.toLowerCase() !== options.agentKey.toLowerCase()) return {valid: false, reason: "envelope_bad_signature"};

  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (envelope.expiresAt < nowSeconds) return {valid: false, reason: "envelope_expired"};
  if (envelope.expiresAt > nowSeconds + ENVELOPE_MAX_TTL_SECONDS) return {valid: false, reason: "envelope_ttl_too_long"};

  const expected = options.expected ?? {};
  if (expected.amountAtomic !== undefined && BigInt(expected.amountAtomic) !== BigInt(envelope.amountAtomic)) {
    return {valid: false, reason: "envelope_mismatch:amountAtomic"};
  }
  if (expected.recipient !== undefined && expected.recipient.toLowerCase() !== envelope.recipient.toLowerCase()) {
    return {valid: false, reason: "envelope_mismatch:recipient"};
  }
  if (expected.asset !== undefined && expected.asset.toLowerCase() !== envelope.asset.toLowerCase()) {
    return {valid: false, reason: "envelope_mismatch:asset"};
  }
  if (expected.chainId !== undefined && expected.chainId !== envelope.chainId) {
    return {valid: false, reason: "envelope_mismatch:chainId"};
  }
  if (expected.requestHash !== undefined && expected.requestHash.toLowerCase() !== envelope.requestHash.toLowerCase()) {
    return {valid: false, reason: "envelope_mismatch:requestHash"};
  }
  if (expected.serviceId !== undefined && expected.serviceId !== envelope.serviceId) {
    return {valid: false, reason: "envelope_mismatch:serviceId"};
  }
  return {valid: true, signer};
}

function assertBytes32(value: string, label: string) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${label} must be a 32-byte hex string`);
}

function assertAddress(value: string, label: string) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`${label} must be an address`);
}

function randomBytes32(): Hex {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}` as Hex;
}

function base64UrlEncode(text: string) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
