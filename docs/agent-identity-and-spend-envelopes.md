# Agent identity and signed spend envelopes: design

Status: **draft for approval. Nothing here is implemented.**

## Goal

A payment made by a Nexora agent should prove two things:

1. **Which agent made it**: a signature by a key that the agent holds and Nexora never sees.
2. **Under which mandate**: the spending limits the operator signed with their own wallet.

Proof is checked in the backend before any money moves. Existing integrations keep working unchanged: envelopes are opt-in per service and per policy (`requireEnvelope`, default off).

## Non-goals

- **No change to payer-signature verification.** EIP-3009 `transferWithAuthorization` / `receiveWithAuthorization` and Permit2 checks stay exactly as they are; the envelope check runs beside them.
- **No second policy model.** The mandate is a signed commitment to the agent's existing `AgentPolicy` fields, and the existing policy engine (`evaluateAgentPolicy`) remains the only place limits are evaluated.
- **No private keys stored.** Nexora stores public keys, signatures, hashes and nonces only.
- **No contract changes.** Verification is off-chain in the backend and the SDK, and deployed contracts are untouched.

## Actors and keys

| Actor | Key | Held by | Used for |
|---|---|---|---|
| Operator | Their wallet (EOA) | Operator | Signs `AgentRegistration` and `Mandate` |
| Agent | New secp256k1 key `agentKey` | The agent's runtime | Signs each `SpendEnvelope` |
| Agent wallet | Circle wallet or external EOA | Circle / operator | Moves USDC (unchanged) |

The agent key is deliberately separate from the agent's Circle wallet. Nexora can operate the Circle wallet, so a signature from it could not prove the agent's intent.

## EIP-712 domain

```
EIP712Domain { name: "Nexora Agent Payments", version: "1" }
```

No `chainId` and no `verifyingContract` appear in the domain, because these signatures are verified off-chain and a mandate covers several chains. Chain binding comes from the `chainIds` list in `Mandate` and the `chainId` field in `SpendEnvelope`. **Decision needed (D1).**

All amounts are **USDC atomic units** (`uint256`, 6 decimals). The existing policy stores floats in USDC; conversion is `round(value × 1e6)`, and comparisons are done on integers.

## Typed data

### AgentRegistration (signed by the operator)

```
AgentRegistration {
  string  agentId;    // Nexora agent id
  address agentKey;   // address of the agent's secp256k1 public key
  uint64  expiresAt;  // unix seconds; registration is invalid after this
  bytes32 nonce;      // random; single use per operator
}
```

Stored as an `agent_credentials` row: `agentId`, `agentKey`, `operatorAddress`, `expiresAt`, `nonce`, `signature`, `registeredAt` and `revokedAt`.

The registration is accepted only if all of these hold:
- the signature recovers to the agent's `operatorAddress`;
- the caller holds a signed session for that operator;
- the nonce is unused;
- `expiresAt` is in the future.

One agent may hold several keys (for rotation). Each key can be revoked on its own.

### Mandate (signed by the operator)

```
Mandate {
  string    agentId;
  address   agentKey;
  uint256   maxPerTxUsdc;       // = policy.transactionCapUsdc
  uint256   dailyLimitUsdc;     // = policy.dailyLimitUsdc
  string[]  allowedServices;    // = policy.v2.serviceAllowlist (empty = any)
  address[] allowedRecipients;  // = policy.recipientAllowlist (empty = any)
  uint256[] chainIds;           // chains the agent may pay on
  uint64    validFrom;
  uint64    validUntil;         // = policy.v2.expiresAt (or explicit)
  uint64    version;            // per agent; increases on every change
}
```

- **The mandate mirrors the existing policy.** Nexora builds the typed data from the agent's stored `AgentPolicy`, and the operator signs it in the policy page.
  - Saving a policy whose fields no longer match the active mandate deactivates that mandate. The operator then re-signs at `version + 1`.
  - So an envelope can only be accepted against limits the operator signed, which also protects against server-side edits to limits.
- **Storage.** Nexora stores `mandateHash` (the EIP-712 struct hash), the typed data, the signature, `version` and status (`active`, `superseded` or `revoked`) in `agent_mandates`.
- **Revocation.** An operator-authenticated call raises the agent's `mandateVersion`, which marks every older mandate revoked. Revocation takes effect immediately and needs no new signature. **Decision needed (D2):** should revocation also be available as an operator-signed message, so it can be done without a Nexora session?
- **Other limits stay outside the mandate.** Weekly/monthly limits, cooldown and max units keep being enforced by the policy engine, but they aren't signed in v1. **Decision needed (D3):** include them in the mandate?

### SpendEnvelope (signed by the agent key)

```
SpendEnvelope {
  bytes32 mandateHash;
  string  serviceId;     // Nexora service id; "" when paying a raw recipient
  address recipient;     // payTo; must equal the payment's recipient
  uint256 amountAtomic;  // must equal the payment amount
  address asset;         // USDC contract on chainId
  uint256 chainId;
  bytes32 requestHash;   // binds the envelope to exactly one payment (below)
  bytes32 nonce;         // random 32 bytes
  uint64  expiresAt;     // short-lived: at most 10 minutes ahead
}
```

`requestHash` binding differs by path:

| Path | requestHash |
|---|---|
| `POST /api/x402/authorize` | the existing `requestHash` from the request body (already unique and replay-checked) |
| Protocol facilitator, EIP-3009 | `keccak256(abi.encode(keccak256(resource), authorization.nonce))` |
| Protocol facilitator, Permit2 | `keccak256(abi.encode(keccak256(resource), permit2.nonce))` |

This ties one envelope to one payer authorization, so an envelope can't be reused with a different payment, even one of the same amount.

### Transport

The envelope travels in the header `X-Nexora-Envelope: base64url(JSON {envelope, signature})`, sent next to the x402 payment header (`PAYMENT-SIGNATURE` or `X-PAYMENT`). For the authorize route it can also be sent as body field `envelope`. The SDK middleware forwards it to the facilitator's verify and settle calls.

## Verification

The check runs in `authorizeX402` and in the protocol facilitator (`verifyFacilitatorPayment` and `settleFacilitatorPayment`). It happens after the unchanged payer-signature checks and before any state change. The first failure rejects the payment with a specific reason code.

1. **Decode.** Decode the envelope; it must be well formed (`envelope_malformed`).
2. **Agent signature.** The signature over `SpendEnvelope` must recover to `envelope.agentKey`, taken from the mandate (`envelope_bad_signature`).
3. **Mandate status.** Look up the mandate by `mandateHash`. It must exist and be `active`, with `version` equal to the agent's current `mandateVersion` and `validFrom ≤ now ≤ validUntil` (`mandate_unknown`, `mandate_revoked`, `mandate_expired`).
4. **Operator signature.** The mandate signature must recover to the agent's `operatorAddress`. This is re-checked from the stored typed data, not trusted from cache (`mandate_bad_signature`).
5. **Agent key status.** The mandate's `agentKey` must have an active, unexpired registration for the same `agentId` (`agent_key_revoked`).
6. **Envelope expiry.** Require `now ≤ envelope.expiresAt ≤ now + 10 min` (`envelope_expired`, `envelope_ttl_too_long`).
7. **Payment match.** Each field must equal the actual payment: `amountAtomic`, `recipient` (payTo), `asset`, `chainId` and `requestHash` (`envelope_mismatch:<field>`). On the authorize path, `serviceId` must equal the service being authorized.
8. **Mandate bounds.**
   - `chainId` must be in `mandate.chainIds`.
   - `amountAtomic` must be ≤ `maxPerTxUsdc`.
   - The recipient must be on `allowedRecipients` and the service on `allowedServices` when those lists are non-empty (`mandate_exceeded:<field>`).
9. **Replay.** Insert `(agentKey, nonce)` into the durable `spend_envelope_nonces` store. A conflict means `envelope_replayed`.
   - This uses a unique index in database mode and the store lock in file mode, the same pattern as the existing request-hash guard.
   - Rows are kept until `expiresAt + 1 day`.
   - It must not reuse `facilitatorEvents`, which is capped at 500 entries.
10. **Policy engine.** Run the existing `evaluateAgentPolicy` for the agent named in the mandate. That covers the daily limit (against stored payments), weekly/monthly limits, cooldown and max units.
11. **Receipt.** Record `envelopeHash` and `mandateHash` on the `PaymentRecord`. For the protocol facilitator, also set `agentId` and `agentWallet`, which are currently `null` on that path.

When the envelope is required (see below) and missing, the payment is rejected with `envelope_required`.

When the envelope is not required but present, it is fully verified: a bad envelope is never silently ignored.

When it is absent and not required, behaviour is exactly as today.

### Where `requireEnvelope` comes from

- **Per service:** `ServiceManifest.requireEnvelope` (default `false`). Checked on authorize and, for SDK services, by the facilitator through `paymentRequirements.extra.requireEnvelope`.
- **Per policy:** `AgentPolicy.v2.requireEnvelope` (default `false`). When true, any payment attributed to this agent must carry a valid envelope.
- **SDK middleware:** `nexoraX402({requireEnvelope: true})` returns `402` with `envelope_required` before calling the facilitator.

## SDK (`@nexorafi/x402`)

New exports, as pure functions with no network calls:

- `spendEnvelopeTypes` and `mandateTypes`: the EIP-712 type definitions, plus `NEXORA_AGENT_DOMAIN`.
- `createSpendEnvelope({mandateHash, serviceId, recipient, amountAtomic, asset, chainId, requestHash, ttlSeconds})`: fills a random nonce and `expiresAt`.
- `signSpendEnvelope(envelope, signer)`: `signer` is any `{signTypedData}`, such as a viem account. The SDK never sees raw keys unless the caller passes a local account.
- `encodeEnvelopeHeader(signed)` and `parseEnvelopeHeader(value)`.
- `requestHashForPayment({resource, authorizationNonce})`: implements the binding table above.
- `verifySpendEnvelope(signed, {expected})`: stateless checks 1, 2, 6 and 7. Stateful checks (mandate status, replay, policy) can only be done by the facilitator.
- `hashMandate(mandate)` and `hashSpendEnvelope(envelope)`.

Middleware changes:
- `nexoraX402` and `withNexoraX402` read `X-Nexora-Envelope` and forward it to `verify` and `settle`.
- A new `requireEnvelope` option.
- The client adds an optional `envelope` argument to `verify` and `settle`.

## Backend changes (when approved)

- **Store and schema:**
  - new `agent_credentials`, `agent_mandates` and `spend_envelope_nonces` tables, plus their file-store arrays;
  - an `agentMandateVersion` field on the agent;
  - `envelopeHash` and `mandateHash` on `PaymentRecord`;
  - `requireEnvelope` on `ServiceManifest` and `AgentPolicy.v2`.

  Old stores load with defaults.
- **Routes** (all require a strict signed operator session):
  - `POST /api/agents/:id/keys` registers an agent key;
  - `DELETE /api/agents/:id/keys/:agentKey` revokes it;
  - `GET /api/agents/:id/mandate/typed-data` returns the data to sign from the current policy;
  - `POST /api/agents/:id/mandate` submits the signed mandate;
  - `POST /api/agents/:id/mandate/revoke` revokes it.
- **Verification:** a new `x402/spend-envelope.ts` module with the step list above, called from `authorizeX402` and the protocol facilitator.
- **Frontend:** in the policy page, "Sign mandate", "Revoke", and a key list per agent showing addresses only.

## Tests (when approved)

- **Tampering.** Tamper each `SpendEnvelope` field and each `Mandate` field after signing; each must be rejected with the matching code.
- **Replay.** The same envelope twice: concurrently in both file and database mode, and across authorize and facilitator paths.
- **Expiry.** Expired envelope, TTL too long, expired mandate, mandate not yet valid.
- **Revocation.** Revoked mandate (version bumped), superseded mandate after a policy edit, revoked agent key.
- **Wrong signers.** Wrong agent key (signed by an unregistered key, or by a key registered to another agent); mandate signed by a non-operator.
- **Mandate bounds.** Amount above `maxPerTxUsdc`; chain not in `chainIds`; recipient or service not allowlisted; daily limit exceeded via the policy engine.
- **Required envelope.** `requireEnvelope` on a service or policy with the envelope missing.
- **Backward compatibility.** The existing x402 tests pass unchanged with no envelope.
- **Shared test vectors** in `sdk/x402/test/vectors/spend-envelope.json`: fixed keys (public Anvil test keys only), typed data, expected hashes and signatures, and invalid cases. Both the SDK tests and the backend tests load the same file, proving the SDK signer and the backend verifier agree byte for byte.

## Decisions needed before building

- **D1.** EIP-712 domain without `chainId` (chain bound inside the messages). OK?
- **D2.** Revocation by authenticated session only, or also by operator-signed message?
- **D3.** Sign only the five fields you listed in the mandate, or also weekly/monthly limits, cooldown and max units?
- **D4.** Envelope TTL cap of 10 minutes. OK?
- **D5.** The protocol facilitator currently records SDK payments with no agent and runs no policy. With an envelope present, it would resolve the agent from the mandate and run the policy engine, which is new behaviour on that path. OK?
- **D6.** Where the agent key comes from: generated by the operator in the browser and handed to the agent runtime (shown once, never sent to Nexora), or generated by the agent and registered by address only. The second is safer and is the default in this design.
