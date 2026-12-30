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
`scripts/demo.sh` and `tests/verify_judges.sh` fetch npm and cargo dependencies
themselves when they are missing. Randomised proptest snapshots are no longer
tracked.

## Contract tests

```
cargo test --workspace --offline
```

Result: 49 tests passed, 0 failed.

| Crate | Tests |
|-------|-------|
| `aegis-vault` | 36 |
| `aegis-merchant` | 5 |
| `aegis-fleet` | 8 |

The vault suite covers 15 threat-model tests and `aegis-fleet` covers 6 (21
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
npm test -w @aegispq/sdk    # 7 files, 51 tests
npm test -w @aegispq/cli    # 1 file, 23 tests
npm test -w @aegispq/mcp    # 1 file, 20 tests
npm test -w @aegispq/web    # 2 files, 6 tests
```

All passed. `npm test` at the workspace root reports 100 tests passed.

The SDK suite covers:

- ML-DSA-44/65/87 keygen, sign and verify roundtrips.
- Pinned domain vector
  `2f5d757b65b995b754271c49488839780deff693d7d9b6ec155f383d42025159`.
- Pinned auth-message vector.
- Owner authorization entry: both factors present, no delegate smuggling.
- Muxed `None` vs `Some(0)` and `u64::MAX`.
- Duplicate receipt detection.
- Policy vertical slice (20 policy cases + unfunded-source RPC read test).

The CLI suite covers `settle` destinations `C...`, `G...`, `W...` and `M...`,
`alreadySettled` with exit 0 when the invoice is already paid, `deploy`,
`set-budget` and `session unfreeze`. The MCP suite covers the same destination
set and `submit_payment` returning `alreadySettled: true` with `isError: false`.

## Build

```
npm run build
```

PASS. `npm run build` emits `packages/*/dist` and `apps/web/dist`
(688 modules, `dist/assets/index-BSQhqXZu.js` 885.51 kB / 207.07 kB gzip).
`npm run typecheck --workspaces --if-present` is not clean in this run because
`packages/cli/test/cli.test.ts` has a duplicate `fundVault` property in its
mock object (TS1117).

## Live demo

`npm run demo:live` is the Node-only live demo. It deploys a fresh vault and
merchant on Testnet from the embedded release wasm, approves one invoice, and
runs the two-agent race in about 40 seconds. The web app exposes the same flow
as panel 01.

## wasm

```
sha256sum target/wasm32v1-none/release/aegis_*.wasm
```

```
bf9e79f2121356c4d1830378a19eae46e0bbdc9aa08a78b9607af837c0ab9588  target/wasm32v1-none/release/aegis_fleet.wasm
9978e3df6cdb79a10fc6c6967623e58b08b80323f5b651cbdaafc965cca97144  target/wasm32v1-none/release/aegis_merchant.wasm
336ff1f43424f1d6c35ad2a5d3f0b96ba8e87fe5b9c98e7c7fa2b8ec9564fda7  target/wasm32v1-none/release/aegis_vault.wasm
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

2. **Live Stellar Testnet Protocol 30 host RPC simulation** (`node scripts/testnet_prove.mjs` -> `evidence/testnet/benchmark.json`, `generatedAt` `2026-12-30T15:48:28.293Z`, `iterations: 10`):

| Scheme / Operation | pk (B) | sig (B) | Host CPU insns | Read (B) | Write (B) | `minResourceFee` (stroops) |
|--------------------|--------|---------|----------------|----------|-----------|----------------------------|
| `Ed25519 (account auth)` (`settle_invoice`) | 32 | 64 | 3283694 | 144 | 4500 | 302523 |
| `Ed25519 (source deposit_muxed)` (`deposit_muxed`) | 32 | 64 | 1262603 | 144 | 524 | 155255 |
| `ML-DSA-44 + Ed25519` (`set_budget`) | 1312 | 2420 | 4417014 | 0 | 2032 | 18682 |
| `ML-DSA-65 + Ed25519` (`set_budget`) | 1952 | 3309 | 5476088 | 0 | 2672 | 21397 |
| `ML-DSA-87 + Ed25519` (`set_budget`) | 2592 | 4627 | 7203776 | 0 | 3312 | 25343 |

No host number is estimated; every host row comes directly from live
`simulateTransaction` on `https://soroban-testnet.stellar.org`.

## Testnet status (live verified, Protocol 30)

Executed via `node scripts/testnet_prove.mjs` against
`https://soroban-testnet.stellar.org` (`protocolVersion: 30`, ledgers `6524375`
to `6524409`, `30` successful transactions in `proof.transactions`, plus one
FAILED duplicate transaction in `evidence.onLedgerRace`). Committed
`evidence/testnet/proof.json` and `evidence/testnet/benchmark.json` are
unmodified byte-for-byte generator output; `simulation.error` strings are stored
verbatim (Protocol 30 returns single-line `"HostError: Error(Contract, #22)"` /
`"HostError: Error(Contract, #15)"` / `"HostError: Error(Contract, #6)"` without
diagnostic event trailers, while `--self-check` also validates multi-line
parsing).

`node scripts/check-testnet-proof.mjs --offline` reports `contracts: 5 txs: 30
benchRows: 5 settleTx: 36db96b5211f0fbd6fc13305d2619fb639a1bf88d3a53cb42a224728f4f8e3bd
ledger: 6524387`. `node scripts/check-testnet-proof.mjs --live` reports live
Soroban RPC verified all 30 TXs == SUCCESS and duplicate TX
`1cbf421037b86775422609f4674f9da0cd3aca2f2a02b1d00acd9d50162a2b4c` == FAILED
(settle TX `36db96b5211f0fbd6fc13305d2619fb639a1bf88d3a53cb42a224728f4f8e3bd` @
ledger `6524387`, vault `CC7BFUF3TTGWKYDVNBURIN6M3JFLXAQHFNH3CQGUQSFECSUHSUGVPFXG`,
fee `435710`).

| Contract | Address | Wasm hash |
|----------|---------|-----------|
| `aegis-fleet` | `CDNKVTGVT65UADZCPAJ24YIMYYNODJSRQ5WMYBQT3V4YWPNQAUSBLUG4` | `bf9e79f2121356c4d1830378a19eae46e0bbdc9aa08a78b9607af837c0ab9588` |
| `aegis-merchant` | `CD2F6R5ZCEBGASV3NGHMNYTSDLBVQRIZWKMFCTY5C34VPRTBJKYZAOOD` | `9978e3df6cdb79a10fc6c6967623e58b08b80323f5b651cbdaafc965cca97144` |
| `aegis-vault-v1` (CAP-85 `ExternalRef`) | `CC7BFUF3TTGWKYDVNBURIN6M3JFLXAQHFNH3CQGUQSFECSUHSUGVPFXG` | `336ff1f43424f1d6c35ad2a5d3f0b96ba8e87fe5b9c98e7c7fa2b8ec9564fda7` |
| `aegis-vault-v2` (CAP-85 `Pinned` opt-out) | `CDMXRPHMWP3TTLEZ2B6IRK7PYIFJ4VAQ4K35RQWS5W7IJAFQIEEAOQ36` | `336ff1f43424f1d6c35ad2a5d3f0b96ba8e87fe5b9c98e7c7fa2b8ec9564fda7` |
| `xlm-sac` (native XLM SAC) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | n/a |

Key transactions and evidence:

- Worker A `settle_invoice #1`: `36db96b5211f0fbd6fc13305d2619fb639a1bf88d3a53cb42a224728f4f8e3bd` (SUCCESS, ledger `6524387`, `feeCharged` `435710` stroops vs simulated `minResourceFee` `503209` stroops; under Soroban Protocol 20+ fee refund rules, unused simulated write/rent budget is refunded at ledger close so final `feeCharged` is lower than `minResourceFee`).
- Worker B duplicate simulation for invoice #1: `HostError: Error(Contract, #22)` (`AlreadyPaid`); `vault.spent` unchanged at `10000000`.
- CAP-84 `deposit_muxed` `W...(id=42)`: `2d7ced8273905caf9918f425503ebaf1802d0c668f3a75554a7ee98d50848389` (ledger `6524388`, `5000000` stroops; `muxedBalanceId42` `5000000`, `muxedBalanceId0` `0`).
- Emergency `freeze_session`: `7fd4c494cae8d5d6829225640c35fca73dac2eb5f070f1df86773599d060c3b2` (ledger `6524390`, `sessionEntryLastModifiedLedgerSeq` `6524390`), followed by post-freeze Worker B rejection on unpaid invoice #3: `HostError: Error(Contract, #15)` (`SessionFrozen`).
- CAP-85 `extend_executable_ref_ttl`: `56f453d7e018fbdcc5ce5ef69e813a0665bcf57fa32ebedc6403209fa6126b36` (ledger `6524391`, `liveUntilLedgerBefore` `7042780` -> `liveUntilLedgerAfter` `7052781`, delta `10001`; `remainingTtlBefore` `518390`, `threshold` `518400`, `extendTo` `528390`, `minPersistentTtl` `120960`, `maxEntryTtl` `3110400`).
- CAP-85 `detach_to_pinned_wasm`: `a08a9bb43a8b93b2b59652af71e3d7a5815e1700d8743b3720b3f6dd13142c55` (ledger `6524392`; `Attached` -> `Pinned`, wasm hash `336ff1f43424f1d6c35ad2a5d3f0b96ba8e87fe5b9c98e7c7fa2b8ec9564fda7`).
- CAP-85 upgrade: upload `aegis_vault_v2_upgrade.wasm` `fa2115fe1cd001f35903a8a1254af541c23152edfa1c9df08403852c7aec5ec5` (ledger `6524396`, wasm hash `4f21bf2451ed7fca7d01a401a5c77ebfa59a912b69b3e50ee8adb33396396b9d`); `propose_upgrade` `911ff4448692a2ef813bcaa6e268c41c413b36bac50e47bbd6bb5f52b6225404` (ledger `6524397`, `proposedAt` `1798645647`, `timelockSecs` `5`); early `execute_upgrade` rejected `HostError: Error(Contract, #6)` (`TimelockNotElapsed`); `execute_upgrade` `15b9ba55f37688cf598b934324f0a0d9fd1e1212d777b3113cd37ddb4835485a` (ledger `6524400`; `vault1` executable ref updated to `4f21bf2451ed7fca7d01a401a5c77ebfa59a912b69b3e50ee8adb33396396b9d`, `vault2` stayed `Pinned` to `336ff1f43424f1d6c35ad2a5d3f0b96ba8e87fe5b9c98e7c7fa2b8ec9564fda7`).
- Plain account settlement, invoice #4: `d3a027b0c6d8f4c9695c35d34123f5c75735f99ddfe769b8f30afd071b353f89` (SUCCESS, ledger `6524407`, supplier `GDUEH6TLVDRPM2BCNDZEYZTDEUZSGAWBQEFNZJOLOQAAWAW72PHRYHFZ`, destination `MDUEH6TLVDRPM2BCNDZEYZTDEUZSGAWBQEFNZJOLOQAAWAW72PHRYAAAAAAAAAAAAQDQK`, amount `2000000` stroops, `receiptRecorded` false).
- On-ledger race, invoice #5: winner worker C `b32988fc4e40c5ce0e024a723610d5a3eaa317dd2517f01669c083fbbaf258a8` (SUCCESS, ledger `6524409`, fee `261222` stroops); loser worker D `1cbf421037b86775422609f4674f9da0cd3aca2f2a02b1d00acd9d50162a2b4c` (FAILED, ledger `6524409`, fee `17103` stroops, `contractError` `22`, `AlreadyPaid`); `vaultSpentAfter` `17000000`.

Operators can re-run or extend with their own funded key via `scripts/testnet_prove.mjs` or the CLI:

```
aegispq keygen --out ./keystore
aegispq deploy --keystore ./keystore --fund
aegispq approve --vault C... --keystore ./keystore --merchant C... \
  --invoice 1 --token C... --amount 20000000 --deadline $(($(date +%s) + 3600)) --agents G...
aegispq session register --vault C... --keystore ./keystore --delegate G... \
  --per-tx-cap 20000000 --epoch-limit 100000000 \
  --tokens C... --destinations C...
aegispq settle --vault C... --keystore ./keystore --merchant W... \
  --invoice 1 --amount 20000000
aegispq receipt --merchant C... --vault C... --invoice 1
```

## Edge cases and risks

- **Live Testnet contracts & RPC retention.** Deployed contracts run on Stellar Testnet with zero-value Testnet XLM. Soroban Testnet RPC retains recent ledgers (~24h to 7d depending on node pruning) and Testnet resets periodically; `./tests/verify_judges.sh` and `scripts/collect-evidence.mjs` verify `evidence/testnet/proof.json` locally first (including `fn === "settle_invoice"` and `contract === vault` on `workerATxHash`), then dynamically look up all 30 committed successful transactions on Soroban Testnet RPC (plus a fail-closed deep envelope and fee verification on `workerATxHash`) with automatic Horizon Testnet archival fallback (`https://horizon-testnet.stellar.org`), and verify the FAILED duplicate transaction on Horizon. The check reports `SKIPPED` (never `PASS` or false `FAIL`) if both endpoints report `NOT_FOUND`/404, are unreachable, or `AEGISPQ_OFFLINE=1` is set.
- **Upgrade WASM provenance.** In `scripts/testnet_prove.mjs` (`aegis_vault_v2_upgrade.wasm`, SHA-256 `4f21bf2451ed7fca7d01a401a5c77ebfa59a912b69b3e50ee8adb33396396b9d`), the v2 upgrade artifact is deterministically derived in-script by appending custom section `aegispq-v2` to the compiled release `aegis_vault.wasm` (`336ff1f43424f1d6c35ad2a5d3f0b96ba8e87fe5b9c98e7c7fa2b8ec9564fda7`), proving CAP-85 upgrade execution end-to-end without maintaining a duplicate contract crate.
- **Offline fixture.** `tests/fixtures/state.json` is Testnet-shaped and marked as a fixture for deterministic CI dry-runs.
- **Browser mirror.** `apps/web` runs the same `@aegispq/sdk` policy evaluator locally, while the Soroban contract re-checks every condition on-chain. Panel 01 runs the same live deploy and race flow as `npm run demo:live` with throwaway Testnet keys kept in the tab.
- **Protocol 30 dependency.** Contracts pin `soroban-sdk = "=30.0.0"`; the wasm build requires `stellar-cli >= 30.0.0`.
- **Merchant receipts are optional.** `settle_invoice` accepts a merchant contract with `record_receipt` (`receipt_recorded = true`), a contract without it (`receipt_recorded = false`), or a plain `G...` account through its `M...` address (`receipt_recorded = false`). The vault's own `Paid` record is what makes a settlement final. A merchant that has a receipt book and refuses with a contract error reverts the whole settlement with `MerchantRejectedReceipt` (#44). A malicious merchant can still refuse to record a receipt by not exposing `record_receipt`, and direct SAC `transfer` invocations via root or CAP-71 `__check_auth` mark the invoice `Paid` inside `aegis-vault` without invoking `aegis-merchant::record_receipt` or emitting `InvoiceSettled` / `ReceiptRecorded`. Recovery assumes settlement went through `settle_invoice`; otherwise use `is_paid` and the vault state.
- **Dependency security triage (`npm audit`).** `npm audit --omit=dev` reports 0 vulnerabilities as of 2026-12-30, axios is pinned to 1.22.0 through an npm override. The remaining `npm audit` findings are in dev and test tooling.

## Known limits

- Not audited.
- Testnet only, with Testnet XLM that has no value.
- One token per vault.
- No x402 endpoint yet.
- The CAP-71 delegated path is unit-tested but not exercised on Testnet.
- A session must be active for a retry to reach the `AlreadyPaid` answer.
