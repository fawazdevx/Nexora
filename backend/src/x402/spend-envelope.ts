// Agent identity, operator mandates and signed spend envelopes.
// Design: docs/agent-identity-and-spend-envelopes.md.
//
// Three EIP-712 messages share one domain:
// - AgentRegistration: the operator registers an agent key (address only).
// - Mandate: the operator signs the agent's spending limits (mirrors AgentPolicy).
// - SpendEnvelope: the agent key signs one specific payment under a mandate.
//
// The envelope check runs beside payer-signature verification (EIP-3009 /
// Permit2), never instead of it. Nexora stores addresses, signatures, hashes and
// nonces only; it never holds an agent's private key.

import {
  encodeAbiParameters,
  getAddress,
  hashStruct,
  isAddress,
  keccak256,
  recoverTypedDataAddress,
  toBytes,
  type Hex
} from "viem";
import {config} from "../config.js";
import {
  claimSpendEnvelopeNonce,
  isVisibleAgent,
  readStore,
  SpendEnvelopeReplayError,
  spendEnvelopeNonceUsed,
  updateStore,
  type AgentCredentialRecord,
  type AgentMandateMessage,
  type AgentMandateRecord,
  type AgentWalletRecord,
  type StoreShape
} from "../store.js";

export const NEXORA_AGENT_DOMAIN = {name: "Nexora Agent Payments", version: "1"} as const;

// D4: an envelope may be valid for at most 10 minutes.
export const ENVELOPE_MAX_TTL_SECONDS = 600;

export const agentRegistrationTypes = {
  AgentRegistration: [
    {name: "agentId", type: "string"},
    {name: "agentKey", type: "address"},
    {name: "expiresAt", type: "uint64"},
    {name: "nonce", type: "bytes32"}
  ]
} as const;

export const mandateTypes = {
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

export const spendEnvelopeTypes = {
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

export type AgentRegistrationMessage = {
  agentId: string;
  agentKey: string;
  expiresAt: number;
  nonce: string;
};

export type SpendEnvelopeMessage = {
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
  envelope: SpendEnvelopeMessage;
  signature: string;
};

export type EnvelopeRejectionCode =
  | "envelope_required"
  | "envelope_malformed"
  | "envelope_unsupported_network"
  | "envelope_bad_signature"
  | "envelope_expired"
  | "envelope_ttl_too_long"
  | "envelope_replayed"
  | `envelope_mismatch:${string}`
  | "mandate_unknown"
  | "mandate_revoked"
  | "mandate_superseded"
  | "mandate_expired"
  | "mandate_not_yet_valid"
  | "mandate_bad_signature"
  | `mandate_exceeded:${string}`
  | "agent_key_revoked"
  | "agent_mismatch";

export class SpendEnvelopeError extends Error {
  readonly status = 403;
  constructor(readonly code: EnvelopeRejectionCode) {
    super(`spend envelope rejected: ${code}`);
    this.name = "SpendEnvelopeError";
  }
}

// ---------------------------------------------------------------------------
// Hashing and request binding
// ---------------------------------------------------------------------------

export function hashMandate(message: AgentMandateMessage): Hex {
  return hashStruct({data: message as never, primaryType: "Mandate", types: mandateTypes});
}

export function hashSpendEnvelope(message: SpendEnvelopeMessage): Hex {
  return hashStruct({data: message as never, primaryType: "SpendEnvelope", types: spendEnvelopeTypes});
}

export function mandateTypedData(message: AgentMandateMessage) {
  return {domain: NEXORA_AGENT_DOMAIN, types: mandateTypes, primaryType: "Mandate" as const, message};
}

export function registrationTypedData(message: AgentRegistrationMessage) {
  return {domain: NEXORA_AGENT_DOMAIN, types: agentRegistrationTypes, primaryType: "AgentRegistration" as const, message};
}

export function spendEnvelopeTypedData(message: SpendEnvelopeMessage) {
  return {domain: NEXORA_AGENT_DOMAIN, types: spendEnvelopeTypes, primaryType: "SpendEnvelope" as const, message};
}

// Facilitator paths: keccak256(abi.encode(keccak256(resource), authorizationNonce)).
// Ties one envelope to exactly one payer authorization.
export function facilitatorRequestHash(resource: string, authorizationNonce: string): Hex {
  return keccak256(
    encodeAbiParameters(
      [{type: "bytes32"}, {type: "bytes32"}],
      [keccak256(toBytes(resource)), authorizationNonce as Hex]
    )
  );
}

export function usdcToAtomic(value: number): bigint {
  return BigInt(Math.round(value * 1_000_000));
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

// X-Nexora-Envelope: base64url(JSON {envelope, signature}). A plain JSON string
// or an already-decoded object (the authorize route's body field) are accepted.
export function parseEnvelope(value: unknown): SignedSpendEnvelope {
  let decoded: unknown = value;
  if (typeof value === "string") {
    const text = value.trim();
    try {
      decoded = JSON.parse(text.startsWith("{") ? text : Buffer.from(text, "base64url").toString("utf8"));
    } catch {
      throw new SpendEnvelopeError("envelope_malformed");
    }
  }
  if (!decoded || typeof decoded !== "object") throw new SpendEnvelopeError("envelope_malformed");
  const {envelope, signature} = decoded as {envelope?: Record<string, unknown>; signature?: unknown};
  if (!envelope || typeof envelope !== "object" || typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    throw new SpendEnvelopeError("envelope_malformed");
  }
  const bytes32 = (field: unknown) => typeof field === "string" && /^0x[0-9a-fA-F]{64}$/.test(field);
  const uint = (field: unknown) => typeof field === "string" && /^\d{1,78}$/.test(field);
  const smallInt = (field: unknown) => typeof field === "number" && Number.isSafeInteger(field) && field >= 0;
  if (
    !bytes32(envelope.mandateHash)
    || typeof envelope.serviceId !== "string" || envelope.serviceId.length > 160
    || typeof envelope.recipient !== "string" || !isAddress(envelope.recipient)
    || !uint(envelope.amountAtomic)
    || typeof envelope.asset !== "string" || !isAddress(envelope.asset)
    || !smallInt(envelope.chainId)
    || !bytes32(envelope.requestHash)
    || !bytes32(envelope.nonce)
    || !smallInt(envelope.expiresAt)
  ) {
    throw new SpendEnvelopeError("envelope_malformed");
  }
  return {
    envelope: {
      mandateHash: envelope.mandateHash as string,
      serviceId: envelope.serviceId,
      recipient: envelope.recipient,
      amountAtomic: envelope.amountAtomic as string,
      asset: envelope.asset,
      chainId: envelope.chainId as number,
      requestHash: envelope.requestHash as string,
      nonce: envelope.nonce as string,
      expiresAt: envelope.expiresAt as number
    },
    signature
  };
}

// ---------------------------------------------------------------------------
// Verification (design: "Verification", steps 1-9; the caller runs the policy
// engine (10) and records the hashes on the receipt (11)).
// ---------------------------------------------------------------------------

export type ExpectedPayment = {
  // The Nexora service being paid, when the path knows it (authorize). Null on
  // the protocol facilitator, where the envelope's serviceId is informational
  // but still checked against the mandate's allowedServices.
  serviceId: string | null;
  recipient: string;
  amountAtomic: bigint;
  asset: string;
  chainId: number;
  requestHash: string;
};

export type VerifiedEnvelope = {
  agent: AgentWalletRecord;
  mandate: AgentMandateRecord;
  envelopeHash: Hex;
  mandateHash: string;
};

export async function verifySpendEnvelope(
  signed: SignedSpendEnvelope,
  expected: ExpectedPayment,
  // consumeNonce: false for verify-only calls (the public /x402/verify), which
  // check that the nonce is unused without spending it. Settlement consumes it.
  options: {now?: Date; consumeNonce?: boolean} = {}
): Promise<VerifiedEnvelope> {
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const envelope = signed.envelope;
  const store = await readStore();

  // Find the mandate first: it names the key that must have signed the envelope.
  const mandate = store.agentMandates.find((item) => item.mandateHash.toLowerCase() === envelope.mandateHash.toLowerCase());
  if (!mandate) throw new SpendEnvelopeError("mandate_unknown");

  // 2. Agent signature.
  const envelopeSigner = await recoverTypedDataAddress({
    ...spendEnvelopeTypedData(envelope),
    signature: signed.signature as Hex
  } as never).catch(() => null);
  if (!envelopeSigner || !sameAddress(envelopeSigner, mandate.message.agentKey)) {
    throw new SpendEnvelopeError("envelope_bad_signature");
  }

  // 3. Mandate status.
  const agent = store.agents.find((item) => isVisibleAgent(item) && item.id === mandate.agentId);
  if (!agent) throw new SpendEnvelopeError("mandate_unknown");
  if (mandate.status === "revoked" || mandate.version !== (agent.mandateVersion ?? 0)) {
    throw new SpendEnvelopeError("mandate_revoked");
  }
  if (mandate.status !== "active") throw new SpendEnvelopeError("mandate_superseded");
  if (nowSeconds < mandate.message.validFrom) throw new SpendEnvelopeError("mandate_not_yet_valid");
  if (nowSeconds > mandate.message.validUntil) throw new SpendEnvelopeError("mandate_expired");

  // 4. Operator signature, re-checked from the stored typed data.
  if (hashMandate(mandate.message).toLowerCase() !== mandate.mandateHash.toLowerCase()) {
    throw new SpendEnvelopeError("mandate_bad_signature");
  }
  const mandateSigner = await recoverTypedDataAddress({
    ...mandateTypedData(mandate.message),
    signature: mandate.signature as Hex
  } as never).catch(() => null);
  if (!mandateSigner || !sameAddress(mandateSigner, agent.operatorAddress)) {
    throw new SpendEnvelopeError("mandate_bad_signature");
  }
  // Limits the operator signed must still be the limits Nexora enforces. A
  // policy edit since signing supersedes the mandate until it is re-signed.
  if (!mandateMatchesPolicy(mandate.message, agent)) throw new SpendEnvelopeError("mandate_superseded");

  // 5. Agent key status.
  if (!activeCredential(store, agent.id, mandate.message.agentKey, nowSeconds)) {
    throw new SpendEnvelopeError("agent_key_revoked");
  }

  // 6. Envelope expiry.
  if (envelope.expiresAt < nowSeconds) throw new SpendEnvelopeError("envelope_expired");
  if (envelope.expiresAt > nowSeconds + ENVELOPE_MAX_TTL_SECONDS) throw new SpendEnvelopeError("envelope_ttl_too_long");

  // 7. Payment match.
  if (BigInt(envelope.amountAtomic) !== expected.amountAtomic) throw new SpendEnvelopeError("envelope_mismatch:amountAtomic");
  if (!sameAddress(envelope.recipient, expected.recipient)) throw new SpendEnvelopeError("envelope_mismatch:recipient");
  if (!sameAddress(envelope.asset, expected.asset)) throw new SpendEnvelopeError("envelope_mismatch:asset");
  if (envelope.chainId !== expected.chainId) throw new SpendEnvelopeError("envelope_mismatch:chainId");
  if (envelope.requestHash.toLowerCase() !== expected.requestHash.toLowerCase()) {
    throw new SpendEnvelopeError("envelope_mismatch:requestHash");
  }
  if (expected.serviceId !== null && envelope.serviceId !== expected.serviceId) {
    throw new SpendEnvelopeError("envelope_mismatch:serviceId");
  }

  // 8. Mandate bounds.
  const bounds = mandate.message;
  if (!bounds.chainIds.includes(envelope.chainId)) throw new SpendEnvelopeError("mandate_exceeded:chainId");
  if (BigInt(envelope.amountAtomic) > BigInt(bounds.maxPerTxUsdc)) throw new SpendEnvelopeError("mandate_exceeded:maxPerTxUsdc");
  if (bounds.allowedRecipients.length > 0 && !bounds.allowedRecipients.some((item) => sameAddress(item, envelope.recipient))) {
    throw new SpendEnvelopeError("mandate_exceeded:recipient");
  }
  if (bounds.allowedServices.length > 0 && !bounds.allowedServices.includes(envelope.serviceId)) {
    throw new SpendEnvelopeError("mandate_exceeded:serviceId");
  }

  // 9. Replay: consume the nonce, durably and atomically.
  if (options.consumeNonce === false) {
    if (await spendEnvelopeNonceUsed({agentKey: bounds.agentKey, nonce: envelope.nonce})) {
      throw new SpendEnvelopeError("envelope_replayed");
    }
    return {agent, mandate, envelopeHash: hashSpendEnvelope(envelope), mandateHash: mandate.mandateHash};
  }
  try {
    await claimSpendEnvelopeNonce({agentKey: bounds.agentKey, nonce: envelope.nonce, expiresAt: envelope.expiresAt, nowSeconds});
  } catch (error) {
    if (error instanceof SpendEnvelopeReplayError) throw new SpendEnvelopeError("envelope_replayed");
    throw error;
  }

  return {agent, mandate, envelopeHash: hashSpendEnvelope(envelope), mandateHash: mandate.mandateHash};
}

// ---------------------------------------------------------------------------
// Agent keys (AgentRegistration)
// ---------------------------------------------------------------------------

export function buildRegistrationTypedData(input: {agentId: string; agentKey: string; expiresAt?: number; now?: Date}) {
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  return registrationTypedData({
    agentId: input.agentId,
    agentKey: getAddress(input.agentKey),
    expiresAt: input.expiresAt ?? nowSeconds + 365 * 24 * 60 * 60,
    nonce: randomBytes32()
  });
}

export async function registerAgentKey(input: {
  agentId: string;
  operatorAddress: string;
  message: unknown;
  signature: string;
  now?: Date;
}) {
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const message = parseRegistrationMessage(input.message);
  if (message.agentId !== input.agentId) throw new Error("registration is for a different agent");
  if (message.expiresAt <= nowSeconds) throw new Error("registration has expired");
  const signer = await recoverTypedDataAddress({
    ...registrationTypedData(message),
    signature: requiredSignature(input.signature)
  } as never).catch(() => null);
  if (!signer || !sameAddress(signer, input.operatorAddress)) {
    throw new Error("registration must be signed by the agent's operator wallet");
  }

  return updateStore((store) => {
    const agent = operatorAgent(store, input.agentId, input.operatorAddress);
    if (store.agentCredentials.some((item) => sameAddress(item.operatorAddress, agent.operatorAddress) && item.nonce.toLowerCase() === message.nonce.toLowerCase())) {
      throw new Error("registration nonce has already been used");
    }
    if (activeCredential(store, agent.id, message.agentKey, nowSeconds)) {
      throw new Error("agent key is already registered");
    }
    const record: AgentCredentialRecord = {
      agentId: agent.id,
      agentKey: getAddress(message.agentKey),
      operatorAddress: agent.operatorAddress,
      expiresAt: message.expiresAt,
      nonce: message.nonce,
      signature: input.signature,
      registeredAt: new Date().toISOString(),
      revokedAt: null
    };
    store.agentCredentials.push(record);
    return record;
  });
}

export async function revokeAgentKey(input: {agentId: string; operatorAddress: string; agentKey: string}) {
  if (!isAddress(input.agentKey)) throw new Error("agentKey is invalid");
  return updateStore((store) => {
    const agent = operatorAgent(store, input.agentId, input.operatorAddress);
    const revokedAt = new Date().toISOString();
    let revoked = 0;
    for (const item of store.agentCredentials) {
      if (item.agentId === agent.id && sameAddress(item.agentKey, input.agentKey) && !item.revokedAt) {
        item.revokedAt = revokedAt;
        revoked += 1;
      }
    }
    if (revoked === 0) throw Object.assign(new Error("agent key not found"), {status: 404});
    return {agentId: agent.id, agentKey: getAddress(input.agentKey), revokedAt};
  });
}

// ---------------------------------------------------------------------------
// Mandates
// ---------------------------------------------------------------------------

// Chains an agent may be mandated to pay on: the configured settlement chains.
export function mandateChainIds() {
  const ids = [config.arc.chainId, config.base.sepoliaChainId, config.arbitrum.sepoliaChainId];
  if (config.circle.agentMainnetsEnabled) ids.push(config.base.mainnetChainId, config.arbitrum.oneChainId);
  return [...new Set(ids)];
}

// The Mandate message for an agent's current policy, ready for the operator to
// sign. Its version is one above the agent's current mandate version.
export async function buildMandateTypedData(input: {
  agentId: string;
  operatorAddress: string;
  agentKey: string;
  chainIds?: number[];
  validUntil?: number;
  now?: Date;
}) {
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const store = await readStore();
  const agent = operatorAgent(store, input.agentId, input.operatorAddress);
  if (!isAddress(input.agentKey) || !activeCredential(store, agent.id, input.agentKey, nowSeconds)) {
    throw new Error("register the agent key before signing a mandate for it");
  }
  const allowedChains = mandateChainIds();
  const chainIds = input.chainIds?.length ? [...new Set(input.chainIds)] : allowedChains;
  if (chainIds.some((id) => !allowedChains.includes(id))) throw new Error("chainIds includes a chain Nexora does not settle on");

  const policyExpiry = policyExpirySeconds(agent);
  let validUntil = input.validUntil ?? policyExpiry ?? nowSeconds + 90 * 24 * 60 * 60;
  if (policyExpiry !== null) validUntil = Math.min(validUntil, policyExpiry);
  if (validUntil <= nowSeconds) throw new Error("mandate validUntil must be in the future");

  const message: AgentMandateMessage = {
    ...policyMirror(agent),
    agentId: agent.id,
    agentKey: getAddress(input.agentKey),
    chainIds,
    validFrom: nowSeconds,
    validUntil,
    version: (agent.mandateVersion ?? 0) + 1
  };
  return {...mandateTypedData(message), mandateHash: hashMandate(message)};
}

export async function submitMandate(input: {
  agentId: string;
  operatorAddress: string;
  message: unknown;
  signature: string;
  now?: Date;
}) {
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const message = parseMandateMessage(input.message);
  if (message.agentId !== input.agentId) throw new Error("mandate is for a different agent");
  if (message.validUntil <= nowSeconds) throw new Error("mandate has expired");
  if (message.validFrom > message.validUntil) throw new Error("mandate validFrom is after validUntil");
  const signer = await recoverTypedDataAddress({
    ...mandateTypedData(message),
    signature: requiredSignature(input.signature)
  } as never).catch(() => null);
  if (!signer || !sameAddress(signer, input.operatorAddress)) {
    throw new Error("mandate must be signed by the agent's operator wallet");
  }
  const allowedChains = mandateChainIds();
  if (message.chainIds.length === 0 || message.chainIds.some((id) => !allowedChains.includes(id))) {
    throw new Error("mandate chainIds must be chains Nexora settles on");
  }

  return updateStore((store) => {
    const agent = operatorAgent(store, input.agentId, input.operatorAddress);
    if (message.version !== (agent.mandateVersion ?? 0) + 1) {
      throw new Error(`mandate version must be ${(agent.mandateVersion ?? 0) + 1}`);
    }
    if (!activeCredential(store, agent.id, message.agentKey, nowSeconds)) {
      throw new Error("the mandate's agent key is not registered for this agent");
    }
    if (!mandateMatchesPolicy(message, agent)) {
      throw new Error("mandate limits do not match the agent's current policy");
    }
    const updatedAt = new Date().toISOString();
    for (const item of store.agentMandates) {
      if (item.agentId === agent.id && item.status === "active") {
        item.status = "superseded";
        item.updatedAt = updatedAt;
      }
    }
    const record: AgentMandateRecord = {
      mandateHash: hashMandate(message),
      agentId: agent.id,
      agentKey: message.agentKey,
      operatorAddress: agent.operatorAddress,
      version: message.version,
      message,
      signature: input.signature,
      status: "active",
      createdAt: updatedAt,
      updatedAt
    };
    store.agentMandates.push(record);
    agent.mandateVersion = message.version;
    return record;
  });
}

// D2: revocation needs an authenticated operator session (checked by the
// route) and no new signature. Raising the version invalidates every older
// mandate immediately.
export async function revokeMandate(input: {agentId: string; operatorAddress: string}) {
  return updateStore((store) => {
    const agent = operatorAgent(store, input.agentId, input.operatorAddress);
    const updatedAt = new Date().toISOString();
    for (const item of store.agentMandates) {
      if (item.agentId === agent.id && item.status === "active") {
        item.status = "revoked";
        item.updatedAt = updatedAt;
      }
    }
    agent.mandateVersion = (agent.mandateVersion ?? 0) + 1;
    return {agentId: agent.id, mandateVersion: agent.mandateVersion, revokedAt: updatedAt};
  });
}

// Keys and mandates for one agent, for the operator's policy page. Addresses,
// hashes and statuses only.
export async function agentIdentityStatus(input: {agentId: string; operatorAddress: string; now?: Date}) {
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const store = await readStore();
  const agent = operatorAgent(store, input.agentId, input.operatorAddress);
  const keys = store.agentCredentials
    .filter((item) => item.agentId === agent.id)
    .map((item) => ({
      agentKey: item.agentKey,
      registeredAt: item.registeredAt,
      expiresAt: item.expiresAt,
      revokedAt: item.revokedAt,
      active: !item.revokedAt && item.expiresAt > nowSeconds
    }));
  const mandates = store.agentMandates
    .filter((item) => item.agentId === agent.id)
    .map((item) => ({
      mandateHash: item.mandateHash,
      agentKey: item.agentKey,
      version: item.version,
      status: item.status,
      validFrom: item.message.validFrom,
      validUntil: item.message.validUntil,
      chainIds: item.message.chainIds,
      // False when the policy changed after signing: the operator must re-sign.
      matchesPolicy: mandateMatchesPolicy(item.message, agent),
      createdAt: item.createdAt
    }))
    .sort((a, b) => b.version - a.version);
  return {
    agentId: agent.id,
    mandateVersion: agent.mandateVersion ?? 0,
    requireEnvelope: Boolean(agent.policy.v2?.requireEnvelope),
    keys,
    mandates
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// D3: the mandate signs the per-transaction cap, daily limit, service and
// recipient allowlists, and validity. Weekly/monthly limits, cooldown and max
// units stay enforced by the policy engine but are not part of the signature.
function policyMirror(agent: AgentWalletRecord) {
  return {
    maxPerTxUsdc: usdcToAtomic(agent.policy.transactionCapUsdc).toString(),
    dailyLimitUsdc: usdcToAtomic(agent.policy.dailyLimitUsdc).toString(),
    allowedServices: [...(agent.policy.v2?.serviceAllowlist ?? [])],
    allowedRecipients: agent.policy.recipientAllowlist.map((item) => getAddress(item))
  };
}

export function mandateMatchesPolicy(message: AgentMandateMessage, agent: AgentWalletRecord) {
  const mirror = policyMirror(agent);
  if (message.maxPerTxUsdc !== mirror.maxPerTxUsdc || message.dailyLimitUsdc !== mirror.dailyLimitUsdc) return false;
  if (!sameSet(message.allowedServices, mirror.allowedServices)) return false;
  if (!sameSet(message.allowedRecipients.map((item) => item.toLowerCase()), mirror.allowedRecipients.map((item) => item.toLowerCase()))) {
    return false;
  }
  const policyExpiry = policyExpirySeconds(agent);
  return policyExpiry === null || message.validUntil <= policyExpiry;
}

function policyExpirySeconds(agent: AgentWalletRecord) {
  const expiresAt = agent.policy.v2?.expiresAt;
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function activeCredential(store: StoreShape, agentId: string, agentKey: string, nowSeconds: number) {
  return store.agentCredentials.find(
    (item) => item.agentId === agentId && sameAddress(item.agentKey, agentKey) && !item.revokedAt && item.expiresAt > nowSeconds
  );
}

function operatorAgent(store: StoreShape, agentId: string, operatorAddress: string) {
  const agent = store.agents.find((item) => isVisibleAgent(item) && item.id === agentId);
  if (!agent) throw Object.assign(new Error("agent not found"), {status: 404});
  if (!sameAddress(agent.operatorAddress, operatorAddress)) {
    throw Object.assign(new Error("agent does not belong to this operator"), {status: 403});
  }
  return agent;
}

function parseRegistrationMessage(value: unknown): AgentRegistrationMessage {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  if (
    typeof record.agentId !== "string" || !record.agentId
    || typeof record.agentKey !== "string" || !isAddress(record.agentKey)
    || typeof record.expiresAt !== "number" || !Number.isSafeInteger(record.expiresAt)
    || typeof record.nonce !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(record.nonce)
  ) {
    throw new Error("registration message is malformed");
  }
  return {agentId: record.agentId, agentKey: record.agentKey, expiresAt: record.expiresAt, nonce: record.nonce};
}

function parseMandateMessage(value: unknown): AgentMandateMessage {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const uint = (field: unknown) => typeof field === "string" && /^\d{1,78}$/.test(field);
  const smallInt = (field: unknown) => typeof field === "number" && Number.isSafeInteger(field) && field >= 0;
  if (
    typeof record.agentId !== "string" || !record.agentId
    || typeof record.agentKey !== "string" || !isAddress(record.agentKey)
    || !uint(record.maxPerTxUsdc) || !uint(record.dailyLimitUsdc)
    || !Array.isArray(record.allowedServices) || !record.allowedServices.every((item) => typeof item === "string")
    || !Array.isArray(record.allowedRecipients) || !record.allowedRecipients.every((item) => typeof item === "string" && isAddress(item))
    || !Array.isArray(record.chainIds) || !record.chainIds.every(smallInt)
    || !smallInt(record.validFrom) || !smallInt(record.validUntil) || !smallInt(record.version)
  ) {
    throw new Error("mandate message is malformed");
  }
  return {
    agentId: record.agentId,
    agentKey: record.agentKey,
    maxPerTxUsdc: record.maxPerTxUsdc as string,
    dailyLimitUsdc: record.dailyLimitUsdc as string,
    allowedServices: record.allowedServices as string[],
    allowedRecipients: record.allowedRecipients as string[],
    chainIds: record.chainIds as number[],
    validFrom: record.validFrom as number,
    validUntil: record.validUntil as number,
    version: record.version as number
  };
}

function requiredSignature(value: string) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(value)) throw new Error("signature is invalid");
  return value as Hex;
}

function sameAddress(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

function sameSet(a: string[], b: string[]) {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((item) => right.has(item));
}

function randomBytes32(): Hex {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Buffer.from(bytes).toString("hex")}` as Hex;
}

