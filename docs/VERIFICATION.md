# Verification

Every claim below comes from a command run in this worktree on 2026-12-30.
Commands are listed exactly; output is quoted from the run, trimmed where noted.

## Environment

```
rustc 1.100.1 (20ddd0171 2026-11-25)
cargo 1.100.1 (3acc79c0c 2026-11-05)
node v24.22.3
npm 11.19.1
```

The release wasm was built with stellar-cli 30.0.1 (f2a7b74175c34585f3b30a1abf42a2d41cbcc390),
and `node scripts/embed-wasm.mjs --check` passed.
`scripts/demo.sh` and `tests/verify.sh` fetch npm and cargo dependencies
themselves when they are missing. Randomised proptest snapshots are no longer
tracked.

## Contract tests

```
cargo test --workspace --offline
```

Result: 49 tests passed, 0 failed.

| Crate | Tests |
|-------|-------|
| `onestub-vault` | 36 |
| `onestub-merchant` | 5 |
| `onestub-fleet` | 8 |

The vault suite covers 15 threat-model tests and `onestub-fleet` covers 6 (21
total), plus the vertical slice:
`one_invoice_two_workers_one_debit`,
`delegated_duplicate_rejected_across_two_independent_workers`,
`failed_transfer_leaves_budget_and_payable_state_unchanged`,
`reapproval_cannot_reset_paid_state`,
`revoke_before_settlement_blocks_the_signed_request` and the muxed
`None`/`Some(0)`/`u64::MAX` cases.

The vault suite also covers the 2026-12-30 contract changes:

- `test_first_write_lifts_ttl_above_network_minimum`: with a network minimum of
  120,960 ledgers, the first write lifts the invoice, session and instance TTLs
  to 518,400.
- `settlement_never_charges_an_agent_for_code_rent`: `settle_invoice` extends
  the instance and leaves the wasm code TTL unchanged.
- `settlement_pays_a_contract_without_a_receipt_book_once`: a contract without
  `record_receipt` is paid once with `receipt_recorded` false.
- `settlement_reports_the_merchant_receipt`: a merchant contract with a receipt
  book records it with `receipt_recorded` true.
- `merchant_refusal_reverts_the_settlement`: a merchant that has a receipt book
  and returns a contract error reverts the settlement with
  `MerchantRejectedReceipt (44)`.

## Clippy

```
cargo clippy --workspace --all-targets --offline -- -D warnings
```

Result: PASS, 0 warnings.

## Threat matrix

```
node tests/threat-matrix.mjs
```

Result: 21 matrix IDs, 0 missing; 6 vertical-slice IDs, 0 missing. The script
parses `docs/THREAT_MODEL.md` and fails if a named Rust test function is absent.

## TypeScript tests

```
npm test -w @onestub/sdk    # 8 files, 59 tests
npm test -w @onestub/cli    # 1 file, 26 tests
npm test -w @onestub/mcp    # 1 file, 23 tests
npm test -w @onestub/web    # 1 file, 4 tests
```

All passed. `npm test` at the workspace root reports 112 tests passed.

The SDK suite covers:

- ML-DSA-44/65/87 keygen, sign and verify roundtrips.
- Pinned domain vector
  `931610c5f8a1882f639d494d92f7df31180917deac142723c856549fae54618b`.
- Pinned auth-message vector.
- Owner authorization entry: both factors present, no delegate smuggling.
- Muxed `None` vs `Some(0)` and `u64::MAX`.
- Duplicate receipt detection.
- `payInvoice`: paid, already paid (also with an expired session), failed, and sent without a
  result.
- Policy vertical slice (20 policy cases + unfunded-source RPC read test).

The CLI suite covers `settle` destinations `C...`, `G...`, `W...` and `M...`,
`alreadySettled` with exit 0 when the invoice is already paid, `deploy`,
`set-budget` and `session unfreeze`. The MCP suite covers the same destination
set and `submit_payment` returning `alreadySettled: true` with `isError: false`.

## Build

```
npm run typecheck --workspaces --if-present
npm run build
```

Both PASS. `npm run build` emits `packages/*/dist` and `apps/web/dist`.

## Live demo

`npm run demo:live` needs only Node. It opens a vault and a merchant on Testnet from the
embedded release wasm and approves two invoices. Agent A runs in its own process and is
killed with SIGKILL as soon as its payment is sent; agent B starts, tries to pay the same
invoice and is told it is already paid. Then both agents pay the second invoice in the same
ledger and one is refused there. The run ends by reading the totals back from the ledger and
fails unless each invoice was paid once. The web page runs the same code with web workers.

## wasm

```
sha256sum target/wasm32v1-none/release/onestub_*.wasm
```

```
b0ae61918c16bf700072cbb7ddee47c3ae8b0e1b6c793657a4b8377d4add84b8  target/wasm32v1-none/release/onestub_fleet.wasm
d382ca21c79738edbd28e9174c0c2cc3dc9ab34bb1dc280fa23cc926ed112599  target/wasm32v1-none/release/onestub_merchant.wasm
6d4102997c65ab8e4947a3db5bc29909b1fd5aafdf8bc2834475daffbc587dbc  target/wasm32v1-none/release/onestub_vault.wasm
```

These hashes match the wasm hashes in `evidence/testnet/proof.json`. The release
vault and merchant wasm are embedded in the SDK by `scripts/embed-wasm.mjs`;
`node scripts/embed-wasm.mjs --check` reports `PASS embedded wasm matches the
release build`. The wasm build is reproducible: the previous release hash was
rebuilt byte for byte on a second machine.

## Benchmark

Two measurements are provided:

1. **Local cryptographic sizing** (`node benches/protocol30-bench.mjs --json evidence/local/bench.json`, `iterations: 30`; exact auth entry sizes and wall-clock medians live in `evidence/local/bench.json`):

| Variant | pk | sig |
|---------|----|-----|
| Ed25519 (account auth) | 32 B | 64 B |
| ML-DSA-44 + Ed25519 | 1312 B | 2420 B |
| ML-DSA-65 + Ed25519 | 1952 B | 3309 B |
| ML-DSA-87 + Ed25519 | 2592 B | 4627 B |

2. **Live Stellar Testnet Protocol 30 host RPC simulation** (`node scripts/testnet_prove.mjs` -> `evidence/testnet/benchmark.json`, `generatedAt` `2026-12-30T19:32:18.383Z`, `iterations: 10`):

| Scheme / Operation | pk (B) | sig (B) | Host CPU insns | Read (B) | Write (B) | `minResourceFee` (stroops) |
|--------------------|--------|---------|----------------|----------|-----------|----------------------------|
| `Ed25519 (account auth)` (`settle_invoice`) | 32 | 64 | 3276722 | 144 | 4500 | 313888 |
| `Ed25519 (source deposit_muxed)` (`deposit_muxed`) | 32 | 64 | 1258303 | 144 | 524 | 161009 |
| `ML-DSA-44 + Ed25519` (`set_budget`) | 1312 | 2420 | 4415817 | 0 | 2032 | 18683 |
| `ML-DSA-65 + Ed25519` (`set_budget`) | 1952 | 3309 | 5474891 | 0 | 2672 | 21399 |
| `ML-DSA-87 + Ed25519` (`set_budget`) | 2592 | 4627 | 7202579 | 0 | 3312 | 25344 |

No host number is estimated; every host row comes directly from live
`simulateTransaction` on `https://soroban-testnet.stellar.org`.

## Testnet status (live verified, Protocol 30)

Executed via `node scripts/testnet_prove.mjs` against
`https://soroban-testnet.stellar.org` (`protocolVersion: 30`, ledgers `6527061`
to `6527095`, `30` successful transactions in `proof.transactions`, plus one
FAILED duplicate transaction in `evidence.onLedgerRace`). Committed
`evidence/testnet/proof.json` and `evidence/testnet/benchmark.json` are
unmodified byte-for-byte generator output; `simulation.error` strings are stored
verbatim (Protocol 30 returns single-line `"HostError: Error(Contract, #22)"` /
`"HostError: Error(Contract, #15)"` / `"HostError: Error(Contract, #6)"` without
diagnostic event trailers, while `--self-check` also validates multi-line
parsing).

`node scripts/check-testnet-proof.mjs --offline` reports `contracts: 5 txs: 30
benchRows: 5 settleTx: 5f642f8fb134b02362659930f9654ab2895459d9a08a8652ebe1e3f10fcf4476
ledger: 6527073`. `node scripts/check-testnet-proof.mjs --live` reports live
Soroban RPC verified all 30 TXs == SUCCESS and duplicate TX
`bc2c9ed48695e4c4e89027b4a4be41d024f017d417bd1b3f67dd4ad20d833fee` == FAILED
(settle TX `5f642f8fb134b02362659930f9654ab2895459d9a08a8652ebe1e3f10fcf4476` @
ledger `6527073`, vault `CBR3TRAU7DWUHGNV6FICKQWEIU76DDKGGULHZBOHLGCHAF3Q54ROFYHA`,
fee `452777`).

| Contract | Address | Wasm hash |
|----------|---------|-----------|
| `onestub-fleet` | `CBANBQ7LOTRXNJXQPRZXA3CU6CZCFVL7FZDEDBXYIMKZG3IJNGNB5ZLS` | `b0ae61918c16bf700072cbb7ddee47c3ae8b0e1b6c793657a4b8377d4add84b8` |
| `onestub-merchant` | `CA3LL52N5Z65IQUNZ7HOOOMIWAK6FVUCLB2PMGHLRXE5LNJOYWP33AQK` | `d382ca21c79738edbd28e9174c0c2cc3dc9ab34bb1dc280fa23cc926ed112599` |
| `onestub-vault-v1` (CAP-85 `ExternalRef`) | `CBR3TRAU7DWUHGNV6FICKQWEIU76DDKGGULHZBOHLGCHAF3Q54ROFYHA` | `6d4102997c65ab8e4947a3db5bc29909b1fd5aafdf8bc2834475daffbc587dbc` |
| `onestub-vault-v2` (CAP-85 `Pinned` opt-out) | `CCD4KAFVJPYBH4K54JROF5VV6AZI6DI6MOWEAATK4H75HBYCVNXJIPMC` | `6d4102997c65ab8e4947a3db5bc29909b1fd5aafdf8bc2834475daffbc587dbc` |
| `xlm-sac` (native XLM SAC) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | n/a |

Key transactions and evidence:

- Worker A `settle_invoice #1`: `5f642f8fb134b02362659930f9654ab2895459d9a08a8652ebe1e3f10fcf4476` (SUCCESS, ledger `6527073`, `feeCharged` `452777` stroops vs simulated `minResourceFee` `522836` stroops; under Soroban Protocol 20+ fee refund rules, unused simulated write/rent budget is refunded at ledger close so final `feeCharged` is lower than `minResourceFee`).
- Worker B duplicate simulation for invoice #1: `HostError: Error(Contract, #22)` (`AlreadyPaid`); `vault.spent` unchanged at `10000000`.
- CAP-84 `deposit_muxed` `W...(id=42)`: `95a81f6ebef33f484dcafaba796225ed87abe54813dff1941350ead9fdf33498` (ledger `6527074`, `5000000` stroops; `muxedBalanceId42` `5000000`, `muxedBalanceId0` `0`).
- Emergency `freeze_session`: `e22ea115960a8550db6cc3dcd922086f263ced0d76a2c4d46023c7ae58919b55` (ledger `6527076`, `sessionEntryLastModifiedLedgerSeq` `6527076`), followed by post-freeze Worker B rejection on unpaid invoice #3: `HostError: Error(Contract, #15)` (`SessionFrozen`).
- CAP-85 `extend_executable_ref_ttl`: `bf8927cdb0e60ba08d6b3e9d2de614b929a1395389b71a2e5db73b471d2833b2` (ledger `6527077`, `liveUntilLedgerBefore` `7045466` -> `liveUntilLedgerAfter` `7055467`, delta `10001`; `remainingTtlBefore` `518390`, `threshold` `518400`, `extendTo` `528390`, `minPersistentTtl` `120960`, `maxEntryTtl` `3110400`).
- CAP-85 `detach_to_pinned_wasm`: `5a3cfa357e08ae6d2bf234cc38d8080a88f2a67946f3618bc6274ec4be9d0254` (ledger `6527078`; `Attached` -> `Pinned`, wasm hash `6d4102997c65ab8e4947a3db5bc29909b1fd5aafdf8bc2834475daffbc587dbc`).
- CAP-85 upgrade: upload `onestub_vault_v2_upgrade.wasm` `3f1c421f7091f48ffdc193e2d04247884bf67892a96b1f2faedf4503a01f4465` (ledger `6527082`, wasm hash `28fcad249211638143b25e09ae488cfc899b38c1c0241b631fa01b3771ef9cf2`); `propose_upgrade` `ba0f0f471c956860ee04f245cdfb57859120f2e81ffbe6f69e12820b010ae615` (ledger `6527083`, `proposedAt` `1798659077`, `timelockSecs` `5`); early `execute_upgrade` rejected `HostError: Error(Contract, #6)` (`TimelockNotElapsed`); `execute_upgrade` `0a35979efdbbbda27d1ad3aba12fc3d9fcddda1d00e7499da84a341706ab459b` (ledger `6527086`; `vault1` executable ref updated to `28fcad249211638143b25e09ae488cfc899b38c1c0241b631fa01b3771ef9cf2`, `vault2` stayed `Pinned` to `6d4102997c65ab8e4947a3db5bc29909b1fd5aafdf8bc2834475daffbc587dbc`).
- Plain account settlement, invoice #4: `6a4c59270c7413865ad4f797f2aacc7af42962f14ad1286b4fc2c99194a53a72` (SUCCESS, ledger `6527093`, supplier `GDXAFY7UYS3DXJL3TRZDVWVMYAKVXFRDUGNAYXMXRLPFMFWWXGLWTEF3`, destination `MDXAFY7UYS3DXJL3TRZDVWVMYAKVXFRDUGNAYXMXRLPFMFWWXGLWSAAAAAAAAAAAAQZXG`, amount `2000000` stroops, `receiptRecorded` false).
- On-ledger race, invoice #5: winner worker C `1bc02db23e24ab82215287b5aa9f68e4782b38c8dfad316c9995f6c43c3884c2` (SUCCESS, ledger `6527095`, fee `271102` stroops); loser worker D `bc2c9ed48695e4c4e89027b4a4be41d024f017d417bd1b3f67dd4ad20d833fee` (FAILED, ledger `6527095`, fee `17100` stroops, `contractError` `22`, `AlreadyPaid`); `vaultSpentAfter` `17000000`.

Operators can re-run or extend with their own funded key via `scripts/testnet_prove.mjs` or the CLI:

```
onestub keygen --out ./keystore
onestub deploy --keystore ./keystore --fund
onestub approve --vault C... --keystore ./keystore --merchant C... \
  --invoice 1 --token C... --amount 20000000 --deadline $(($(date +%s) + 3600)) --agents G...
onestub session register --vault C... --keystore ./keystore --delegate G... \
  --per-tx-cap 20000000 --epoch-limit 100000000 \
  --tokens C... --destinations C...
onestub settle --vault C... --keystore ./keystore --merchant W... \
  --invoice 1 --amount 20000000
onestub receipt --merchant C... --vault C... --invoice 1
```

## Edge cases and risks

- **Live Testnet contracts & RPC retention.** Deployed contracts run on Stellar Testnet with zero-value Testnet XLM. Soroban Testnet RPC retains recent ledgers (~24h to 7d depending on node pruning) and Testnet resets periodically; `./tests/verify.sh` and `scripts/collect-evidence.mjs` verify `evidence/testnet/proof.json` locally first (including `fn === "settle_invoice"` and `contract === vault` on `workerATxHash`), then dynamically look up all 30 committed successful transactions on Soroban Testnet RPC (plus a fail-closed deep envelope and fee verification on `workerATxHash`) with automatic Horizon Testnet archival fallback (`https://horizon-testnet.stellar.org`), and verify the FAILED duplicate transaction on Horizon. The check reports `SKIPPED` (never `PASS` or false `FAIL`) if both endpoints report `NOT_FOUND`/404, are unreachable, or `ONESTUB_OFFLINE=1` is set.
- **Upgrade WASM provenance.** In `scripts/testnet_prove.mjs` (`onestub_vault_v2_upgrade.wasm`, SHA-256 `28fcad249211638143b25e09ae488cfc899b38c1c0241b631fa01b3771ef9cf2`), the v2 upgrade artifact is deterministically derived in-script by appending custom section `onestub-v2` to the compiled release `onestub_vault.wasm` (`6d4102997c65ab8e4947a3db5bc29909b1fd5aafdf8bc2834475daffbc587dbc`), proving CAP-85 upgrade execution end-to-end without maintaining a duplicate contract crate.
- **Offline fixture.** `tests/fixtures/state.json` is Testnet-shaped and marked as a fixture for deterministic CI dry-runs.
- **Web page.** `apps/web` runs the live demo with throwaway Testnet keys kept in the tab. The Soroban contract checks every condition on-chain.
- **Protocol 30 dependency.** Contracts pin `soroban-sdk = "=30.0.0"`; the wasm build requires `stellar-cli >= 30.0.0`.
- **Merchant receipts are optional.** `settle_invoice` accepts a merchant contract with `record_receipt` (`receipt_recorded = true`), a contract without it (`receipt_recorded = false`), or a plain `G...` account through its `M...` address (`receipt_recorded = false`). The vault's own `Paid` record is what makes a settlement final. A merchant that has a receipt book and refuses with a contract error reverts the whole settlement with `MerchantRejectedReceipt` (#44). A malicious merchant can still refuse to record a receipt by not exposing `record_receipt`, and direct SAC `transfer` invocations via root or CAP-71 `__check_auth` mark the invoice `Paid` inside `onestub-vault` without invoking `onestub-merchant::record_receipt` or emitting `InvoiceSettled` / `ReceiptRecorded`. Recovery assumes settlement went through `settle_invoice`; otherwise use `is_paid` and the vault state.
- **Dependency security triage (`npm audit`).** `npm audit --omit=dev` reports 0 vulnerabilities as of 2026-12-30, axios is pinned to 1.22.0 through an npm override. The remaining `npm audit` findings are in dev and test tooling.

## Known limits

- Not audited.
- Testnet only, with Testnet XLM that has no value.
- One token per vault.
- No x402 endpoint yet.
- The CAP-71 delegated path is unit-tested but not exercised on Testnet.
