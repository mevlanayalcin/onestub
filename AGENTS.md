# Onestub: runbook

Machine-readable entrypoint for autonomous verification and local execution. Zero secrets or funded keys are required to build, test, or verify committed Testnet evidence.

## Quick Commands

```bash
npm install
npm run demo:live          # Node only, no Rust, no wallet: opens a fresh vault on Testnet, kills an agent mid-payment, then races two agents (about 40 seconds)
./scripts/demo.sh          # Fetches dependencies, then builds, runs unit tests, offline vertical slice and cost table
./tests/verify.sh   # Full verification matrix (Rust + TS + WASM + embedded wasm + Testnet proof/RPC)
```

For offline environments (air-gapped or after Soroban Testnet retention pruning):

```bash
cargo fetch --locked       # Once when Cargo cache is cold
ONESTUB_OFFLINE=1 ./tests/verify.sh
```

## Components & Entrypoints

| Target | Command | Notes |
|--------|---------|-------|
| Rust workspace | `cargo test --workspace --offline --locked` | `49` tests (`onestub-vault` 36, `onestub-merchant` 5, `onestub-fleet` 8) |
| Threat matrix | `node tests/threat-matrix.mjs` | Verifies all `21` threats + `6` vertical-slice IDs in `docs/THREAT_MODEL.md` |
| TypeScript suite | `npm test` | `112` tests (`@onestub/sdk` 59, `@onestub/cli` 26, `@onestub/mcp` 23, `@onestub/web` 4) |
| Web dashboard | `npm run dev -w @onestub/web` | The same demo in the browser; also on GitHub Pages |
| MCP stdio server | `ONESTUB_STATE=tests/fixtures/state.json node packages/mcp/dist/index.js` | Exposes `get_budget`, `dry_run_policy`, `submit_payment`, `get_receipt`; `submit_payment` accepts `C...`, `G...`, `W...` or `M...` and returns `alreadySettled: true`, `isError: false` when already paid |
| CLI binary | `node packages/cli/dist/index.js --help` | `dry-run`, `inspect`, `receipt`, `keygen`, `settle` (accepts `C...`, `G...`, `W...` or `M...` and exits 0 with `alreadySettled` when paid), `deploy`, `set-budget`, `session unfreeze` |
| Live demo | `npm run demo:live` | Node only, no Rust, no wallet; opens a fresh vault on Testnet, kills an agent process mid-payment, then races two agents |
| Release wasm check | `node scripts/embed-wasm.mjs --check` | Proves the vault and merchant wasm embedded in the SDK match the release build |
| Testnet proof | `node scripts/check-testnet-proof.mjs --live` | Verifies all 30 successful TXs plus the FAILED duplicate TX (`AlreadyPaid` #22) on Horizon, with fail-closed `workerATxHash` XDR and fee parity |

## Key Evidence Files

- `evidence/testnet/proof.json`: Live Stellar Testnet (Protocol 30) contract IDs (`onestub-fleet`, `onestub-merchant`, `onestub-vault` v1 and `Pinned` v2), `30` successful transaction hashes (`ledgers 6527061 to 6527095`), and `evidence.onLedgerRace` with the failed duplicate transaction (`AlreadyPaid` #22).
- `evidence/testnet/benchmark.json`: Live Soroban `simulateTransaction` host CPU/write/fee measurements for Ed25519 and ML-DSA-44/65/87.
