// Generates spend-envelope.json: shared EIP-712 test vectors for the Nexora
// agent identity / spend envelope messages. Built with plain viem, independent
// of both the SDK and the backend; both test suites load the output and must
// reproduce every hash and signature exactly.
//
// Run from sdk/x402: node test/vectors/generate-spend-envelope.mjs
// ECDSA signatures are deterministic (RFC 6979), so re-running gives the same file.
//
// Keys are the public Anvil/Hardhat development keys #1 and #2. Never use them
// for anything but tests.

import {writeFileSync} from "node:fs";
import {encodeAbiParameters, hashStruct, keccak256, toBytes} from "viem";
import {privateKeyToAccount} from "viem/accounts";

const operatorKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const agentKey = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const operator = privateKeyToAccount(operatorKey);
const agent = privateKeyToAccount(agentKey);

const domain = {name: "Nexora Agent Payments", version: "1"};
const types = {
  AgentRegistration: [
    {name: "agentId", type: "string"},
    {name: "agentKey", type: "address"},
    {name: "expiresAt", type: "uint64"},
    {name: "nonce", type: "bytes32"}
  ],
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
  ],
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
};
const only = (name) => ({[name]: types[name]});

const agentId = "agent-vector-1";
const verifyAt = 1_700_000_000;

const registration = {agentId, agentKey: agent.address, expiresAt: 1_900_000_000, nonce: `0x${"a1".repeat(32)}`};
const registrationSignature = await operator.signTypedData({domain, types: only("AgentRegistration"), primaryType: "AgentRegistration", message: registration});

const mandate = {
  agentId,
  agentKey: agent.address,
  maxPerTxUsdc: "100000000",
  dailyLimitUsdc: "1000000000",
  allowedServices: [],
  allowedRecipients: [],
  chainIds: [5042002, 84532, 421614],
  validFrom: verifyAt - 3600,
  validUntil: 1_800_000_000,
  version: 1
};
const mandateHash = hashStruct({data: mandate, primaryType: "Mandate", types: only("Mandate")});
const mandateSignature = await operator.signTypedData({domain, types: only("Mandate"), primaryType: "Mandate", message: mandate});

const envelope = {
  mandateHash,
  serviceId: "svc-x402",
  recipient: "0x3333333333333333333333333333333333333333",
  amountAtomic: "10000",
  asset: "0x6666666666666666666666666666666666666666",
  chainId: 5042002,
  requestHash: `0x${"0".repeat(62)}ab`,
  nonce: `0x${"b2".repeat(32)}`,
  expiresAt: verifyAt + 300
};
const envelopeHash = hashStruct({data: envelope, primaryType: "SpendEnvelope", types: only("SpendEnvelope")});
const envelopeSignature = await agent.signTypedData({domain, types: only("SpendEnvelope"), primaryType: "SpendEnvelope", message: envelope});
const header = Buffer.from(JSON.stringify({envelope, signature: envelopeSignature}), "utf8").toString("base64url");

const resource = "https://seller.example/paid";
const authorizationNonce = `0x${"c3".repeat(32)}`;
const facilitatorRequestHash = keccak256(
  encodeAbiParameters([{type: "bytes32"}, {type: "bytes32"}], [keccak256(toBytes(resource)), authorizationNonce])
);

// Signed by a key that is not registered for the agent.
const strangerSignature = await operator.signTypedData({domain, types: only("SpendEnvelope"), primaryType: "SpendEnvelope", message: envelope});

// Each case changes one envelope field after signing (or swaps the signature).
// Every one must be rejected; the reason is what both verifiers report.
const tampered = (field, value) => ({name: `tampered ${field}`, envelope: {...envelope, [field]: value}, signature: envelopeSignature, reason: "envelope_bad_signature"});
const invalid = [
  tampered("serviceId", "svc-other"),
  tampered("recipient", "0x4444444444444444444444444444444444444444"),
  tampered("amountAtomic", "10001"),
  tampered("asset", "0x7777777777777777777777777777777777777777"),
  tampered("chainId", 84532),
  tampered("requestHash", `0x${"0".repeat(62)}ac`),
  tampered("nonce", `0x${"b3".repeat(32)}`),
  tampered("expiresAt", verifyAt + 301),
  {name: "signed by a key other than the agent key", envelope, signature: strangerSignature, reason: "envelope_bad_signature"},
  {name: "expired", envelope, signature: envelopeSignature, verifyAt: envelope.expiresAt + 1, reason: "envelope_expired"},
  {name: "valid for longer than 10 minutes", envelope, signature: envelopeSignature, verifyAt: envelope.expiresAt - 601, reason: "envelope_ttl_too_long"}
];

const vectors = {
  description: "Nexora agent identity and spend envelope EIP-712 vectors. Keys are public Anvil development keys: test use only.",
  domain,
  types,
  keys: {
    operator: {privateKey: operatorKey, address: operator.address},
    agent: {privateKey: agentKey, address: agent.address}
  },
  verifyAt,
  registration: {message: registration, signature: registrationSignature},
  mandate: {message: mandate, structHash: mandateHash, signature: mandateSignature},
  envelope: {message: envelope, structHash: envelopeHash, signature: envelopeSignature, header},
  facilitatorRequestHash: {resource, authorizationNonce, requestHash: facilitatorRequestHash},
  invalid
};

writeFileSync(new URL("./spend-envelope.json", import.meta.url), `${JSON.stringify(vectors, null, 2)}\n`);
console.log("wrote spend-envelope.json");
