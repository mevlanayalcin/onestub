# Onestub architecture

Onestub is one invoice, two workers, one debit: an ML-DSA root owner approves a
merchant invoice, two independent delegated workers may try to settle it, and
the vault permits exactly one debit. The vault's own `Paid` record is final. A
merchant contract may also keep its own receipt, so a worker that lost the
response can recover it without sharing a database.

## Layers

```
apps/web (one static page)
        │  the live demo: each agent runs in its own web worker
        ▼
packages/sdk (@onestub/sdk)
        │  domain separation, auth entries, XDR builders, policy, decode, receipts,
        │  safe retries, embedded release wasm, live demo
        ├──────────────┐
        ▼              ▼
packages/cli      packages/mcp
(human operator)  (AI agent, policy-bounded)
        └──────┬───────┘
               ▼
     Stellar Testnet · Protocol 30
     ┌──────────────┐   ┌────────────────────┐
     │ onestub-fleet  │──▶│ shared executable  │
     │ CAP-85       │   │ ref "onestub-vault-v1"│
     └──────┬───────┘   └─────────┬──────────┘
            │ deploys              │
            ▼                      ▼
     ┌──────────────┐      ┌──────────────────┐
     │ onestub-vault  │      │ onestub-merchant   │
     │ root ML-DSA  │      │ optional write-  │
     │ + AND-mode   │─────▶│ once receipt per │
     │ CAP-71/84    │      │ (vault, invoice) │
     └──────────────┘      └──────────────────┘
```

## Trust boundaries

- The root ML-DSA key never reaches an agent. It lives in the owner's browser,
  CLI keystore (`0600`) or an HSM. The MCP server only loads a worker key.
- The worker is an ordinary Stellar account. The host verifies its Ed25519
  authorization entry; the vault enforces the delegate session on top.
- The merchant is a separate trust domain. Settlement accepts a contract with
  `record_receipt`, a contract without it, or a plain `G...` account through its
  `M...` address. The vault's own `Paid` record is what makes a settlement
  final. A merchant contract that keeps a receipt book and refuses with a
  contract error reverts the whole settlement with `MerchantRejectedReceipt`
  (#44).
- The web page runs the live demo with throwaway Testnet keys that stay in the tab.
  It is not a security boundary; the contract checks every condition.

## Retrying after a crash

`payInvoice` in `packages/sdk/src/pay.ts` is the one place where an agent pays, used
by the CLI, the MCP server and the demo. It signs, sends and waits. On any failure it
reads the vault's `is_paid`, which needs no session, and reports `alreadyPaid` with the
merchant's receipt when the invoice is settled. A transaction that was sent but has no
result yet is reported as `unknown`. Calling again is safe in every case.

## What makes a signature valid

The FIPS 204 context binds a signature to the network id, the exact vault
address and the protocol tag:

```
sha256(network_id ‖ Address.toScVal(vault).toXDR() ‖ "Onestub:v1")
```

The root signs `"Onestub:auth:v1" ‖ level_tag ‖ signature_payload`, where
`signature_payload` is the host's 32-byte authorization hash. The Ed25519
co-signer signs the same message. A signature made for Dsa65 cannot verify under
Dsa44, on another network, or against another vault.

## Storage lifetime and rent

Vault, merchant and fleet set the TTL threshold one day (17,280 ledgers) below
the 518,400 ledger target. The network gives a new persistent entry about
120,960 ledgers (7 days). The first write lifts the entry to 518,400, about 30
days, so entries do not stay at the 7-day network minimum.

Owner actions extend the vault instance and the shared wasm code. `settle_invoice`
and `deposit_muxed` extend only the instance, so an agent or a depositor never
pays code rent. The fleet keeps its executable reference entry with the same
threshold and target.

## The vertical slice

1. The owner signs `approve_invoice(merchant, id, token, amount, deadline, agents)`.
2. The owner registers a delegate session with per-transaction cap, fixed 24h
   epoch limit, token/destination allowlists and an expiry ledger.
3. Worker A signs `settle_invoice(worker, muxed destination, id, amount)`. The
   destination is `W...` for a merchant contract or `M...` for a plain `G...`
   account. The vault transfers through the token SAC to `<merchant, id>`, marks
   the invoice paid, increments `spent`, calls `record_receipt` when the
   merchant is a wasm contract that exposes it, sets `receipt_recorded`, and
   emits `InvoiceSettled`. If the merchant has a receipt book and returns a
   contract error, the whole settlement reverts with `MerchantRejectedReceipt`
   (#44). (Note: direct SAC `transfer` invocations authorized via root or CAP-71
   `__check_auth` mark the invoice paid inside `onestub-vault` without invoking
   `record_receipt` or emitting `InvoiceSettled`.)
4. Worker B retries the same invoice. With an active session, the vault returns
   `AlreadyPaid (22)` and no second transfer happens. Both attempts can land in
   the same ledger, one SUCCESS and one FAILED with `AlreadyPaid (22)`. The CLI
   and MCP server turn that refusal into `alreadySettled` with exit 0 or
   `isError: false`.
5. Worker B reads the merchant receipt `(vault, id)` when the merchant keeps a
   receipt book and learns the settlement succeeded. For a plain account or a
   contract without a receipt book, `is_paid` and the vault state are the
   record.

The full sequence is covered by `contracts/onestub-vault/src/test.rs` and the
offline slice in `tests/vertical-slice.mjs`.
