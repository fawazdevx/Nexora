# Funding a Nexora agent's Extended account from its Circle wallet

Status: **research only**. Nothing in this document is implemented, and no transfer code exists. Researched 2026-12-15 against Extended's official documentation.

Sources:

- [Extended docs: Deposits and Withdrawals][ui] ("UI doc")
- [Extended API documentation][api] ("API doc")
- [Extended docs: overview][overview]

Every statement below is tagged **Verified** (stated in the docs, quoted or closely paraphrased), **Conflict** (the two official pages disagree), or **Not documented**. Nothing here has been tested against Extended's live or test systems.

## Summary

| Question | Answer |
|---|---|
| Does Extended accept USDC from Arc? | **Verified.** Arc is listed for USDC deposits and withdrawals, and "USDC and EURC must be Circle's native tokens". [ui] |
| Is it Arc mainnet or Arc Testnet? | **Verified.** "Our Mainnet is running on `Arc`." [api] |
| Is a bridge needed from Arc? | **Conflict.** The UI doc says Arc funds move "directly, with no bridge", and other chains use Circle CCTP. The API doc says "EVM deposit requires bridging" through rhino.fi. |
| Can an agent deposit from Arc Testnet? | **Not documented, and very likely no.** Extended's testnet runs on Starknet Sepolia, funded by a faucet. [api] |
| Can a Circle developer-controlled wallet own or fund an Extended account? | **Not documented.** |
| Fees | **Verified.** "Extended charges no deposit or withdrawal fee"; CCTP or rhino.fi fees and source-chain gas still apply. On Arc, gas is paid in USDC. [ui] |

**Consequence for Nexora's testnet-first rule:** no documented path moves Arc Testnet USDC from an agent's Circle wallet into an Extended testnet account. Testnet trading can only use faucet funds. Funding from Arc is a mainnet-only capability as far as the docs show.

## What the docs say

### Supported networks and assets (UI doc)

| Network | USDC | Deposit ETA | Withdrawal ETA |
|---|---|---|---|
| Arc | yes (native Circle USDC) | ~1 min | ~5 min |
| Ethereum / Arbitrum / Base | yes | Fast ~1 min, Slow ~15 min | ~5 min |
| Avalanche | yes | ~1 min | ~5 min |
| Polygon | yes | ~3 min | ~5 min |

- **Excluded tokens and chains.** Bridged USDC (for example USDC.e) is not accepted, and "BNB Chain is no longer supported." [ui]
- **Limits.** The maximum is 10,000,000 USDC per CCTP transaction. No per-chain protocol minimum is documented; the app shows one ("for example 5 USDC"). [ui]
- **Destination.** A deposit "goes to the sub-account selected in the app." [ui]
- **Screening.** "Before your first deposit, the app runs a wallet compatibility check and screens your wallet address." [ui]
- **Where to deposit.** "Deposit only through the Extended app or API." [ui]

### Programmatic EVM deposit (API doc)

The API doc describes the only programmatic deposit flow, in four steps:

1. `GET /api/v1/user/bridge/config` returns the bridge contract per chain, for example `{"chain":"ARB","contractAddress":"0x1041…8ad0"}`.
2. `GET /api/v1/user/bridge/quote?chainIn=<EVM>&chainOut=STRK&amount=…&asset=…` returns `{id, fee}`.
3. `POST /api/v1/user/bridge/quote?id=<id>` commits the quote, and rhino.fi starts watching the origin chain.
4. Call `depositWithId` on the source-chain bridge contract "with the exact same ID, amount, and token address."

The API doc also warns: "Incorrectly sent funds are non-recoverable by Extended," and "Test with a small amount first."

**Not documented:**
- the Arc entry in `bridge/config`
- the contract or ABI for a direct Arc deposit
- the response of step 3
- how to target a specific sub-account (no account parameter exists)
- authentication for the bridge endpoints (in general, reads need an API key; writes need an API key plus a Stark signature)

### Withdrawals

- **Destination.** "Withdrawals are only permitted to wallets that are linked to the authorised account." [api] Funds go to "the same address, on the network you choose." [ui]
- **Arc support.** **Conflict:** the UI doc lists Arc for withdrawals (~5 min). The API doc's `chainId` examples for `POST /api/v1/user/withdrawal` are ARB, ETH, BASE, BSC, AVAX and POLYGON, without Arc.
- **Cooldown.** With more than $100,000 of withdrawals in progress, wait 1 minute between withdrawals. [ui]

### Accounts, sub-accounts and keys

- **Sub-accounts.** There are up to 10 sub-accounts per wallet address: `accountIndex` 0 is the main account and 1–9 are extra sub-accounts. Each has "unique API and Stark keys." [api]
- **Transfers.** Funds move between sub-accounts with `POST /api/v1/user/transfer`, which is Stark-signed. [api]
- **Custody.** "All user funds are fully self-custodied in on-chain smart contracts." [api]

## Candidate flow (mainnet, NOT implemented)

This sketch describes how an operator-approved funding step could look if the open questions below resolve favourably. It is not a design commitment.

1. **Link the wallet.** The operator links the agent's Arc Circle wallet as the Extended account's wallet, and each Nexora agent maps to one Extended sub-account (`accountIndex`). Nexora stores only non-secret metadata: network, sub-account label and index, notes.
2. **Approve the deposit.** The operator approves a specific deposit amount. It runs through the existing Nexora policy engine (per-transaction cap, daily limit, contract allowlist containing only Extended's documented Arc deposit contract) and the approval queue.
3. **Submit the transfer.** Nexora submits the Circle contract execution from the agent's Arc wallet to Extended's documented Arc deposit target. It uses the same Circle execution path and gas checks as agent x402 settlement, with an idempotency key per approval.
4. **Reconcile.** Nexora confirms arrival with `GET /api/v1/user/assetOperations?type=DEPOSIT` (status CREATED, IN_PROGRESS, COMPLETED or REJECTED), using the operator's read-only API key. The key is held by the operator or the signer, never stored by Nexora. The result is recorded as a Nexora receipt.
5. **Withdraw back.** Withdrawals return to the linked wallet only (an Extended rule). They're signed with the sub-account's Stark key in the operator's signer, never by Nexora.

## Open questions (must be answered before any implementation)

1. **Arc deposit mechanism.** Is a deposit from Arc a direct contract call (which contract and ABI?), a CCTP transfer, or the rhino.fi `depositWithId` flow? The two official pages disagree. Ask Extended, or inspect `GET /api/v1/user/bridge/config` on mainnet with a read-only key.
2. **Circle wallets as account owners.** Can a Circle developer-controlled wallet (EOA or SCA) complete Extended onboarding, which derives or registers the Stark key from a wallet signature? Circle wallets can sign typed data through the API, but Extended doesn't document support for that path or for smart-contract accounts.
3. **Wallet screening.** Will Extended's address screening accept a Circle-custodied wallet?
4. **Sub-account targeting.** How is an EVM deposit credited to a particular sub-account when depositing through the API rather than the UI?
5. **Arc withdrawals via API.** The UI lists Arc, but the API examples don't. Is `chainId=ARC` (or similar) accepted?
6. **Testnet.** Is there any Extended testnet path for Arc Testnet USDC? If not, Nexora's testnet story is "faucet-funded Extended testnet account plus policy and approvals only", and real funding is mainnet-only.
7. **Minimums and limits.** What are the minimum deposit per chain and any per-account daily limit? `DAILY_LIMIT_EXCEED` appears as a rejection reason, but the limit itself isn't documented.
8. **Bridge endpoint authentication.** Which keys do `bridge/config` and `bridge/quote` require?

[ui]: https://docs.extended.exchange/extended-resources/account-operations/deposits-and-withdrawals
[api]: https://api.docs.extended.exchange/
[overview]: https://docs.extended.exchange/
