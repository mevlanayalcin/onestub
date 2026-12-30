# AegisPQ: Agent and Judge Runbook

Machine-readable entrypoint for autonomous verification and local execution. Zero secrets or funded keys are required to build, test, or verify committed Testnet evidence.

## Quick Commands

```bash
npm install
npm run demo:live          # Node only, no Rust, no wallet: deploys a fresh vault on Testnet and runs the two-agent race in about 40 seconds
./scripts/demo.sh          # Fetches dependencies, then builds, runs unit tests, offline vertical slice and cost table
./tests/verify_judges.sh   # Full verification matrix (Rust + TS + WASM + embedded wasm + Testnet proof/RPC)
```

For offline environments (air-gapped or after Soroban Testnet retention pruning):

```bash
cargo fetch --locked       # Once when Cargo cache is cold
AEGISPQ_OFFLINE=1 ./tests/verify_judges.sh
```

## Components & Entrypoints

| Target | Command | Notes |
|--------|---------|-------|
| Rust workspace | `cargo test --workspace --offline --locked` | `49` tests (`aegis-vault` 36, `aegis-merchant` 5, `aegis-fleet` 8) |
| Threat matrix | `node tests/threat-matrix.mjs` | Verifies all `21` threats + `6` vertical-slice IDs in `docs/THREAT_MODEL.md` |
| TypeScript suite | `npm test` | `100` tests (`@aegispq/sdk` 51, `@aegispq/cli` 23, `@aegispq/mcp` 20, `@aegispq/web` 6) |
| Web dashboard | `npm run dev -w @aegispq/web` | Local Vite server; panel 01 runs the same live race as `demo:live`; live copy at GitHub Pages |
| MCP stdio server | `AEGISPQ_STATE=tests/fixtures/state.json node packages/mcp/dist/index.js` | Exposes `get_budget`, `dry_run_policy`, `submit_payment`, `get_receipt`; `submit_payment` accepts `C...`, `G...`, `W...` or `M...` and returns `alreadySettled: true`, `isError: false` when already paid |
| CLI binary | `node packages/cli/dist/index.js --help` | `dry-run`, `inspect`, `receipt`, `keygen`, `settle` (accepts `C...`, `G...`, `W...` or `M...` and exits 0 with `alreadySettled` when paid), `deploy`, `set-budget`, `session unfreeze` |
| Live demo | `npm run demo:live` | Node only, no Rust, no wallet; deploys a fresh vault on Testnet and runs the race in about 40 seconds |
| Release wasm check | `node scripts/embed-wasm.mjs --check` | Proves the vault and merchant wasm embedded in the SDK match the release build |
| Testnet proof | `node scripts/check-testnet-proof.mjs --live` | Verifies all 30 successful TXs plus the FAILED duplicate TX (`AlreadyPaid` #22) on Horizon, with fail-closed `workerATxHash` XDR and fee parity |

## Key Evidence Files

- `evidence/testnet/proof.json`: Live Stellar Testnet (Protocol 30) contract IDs (`aegis-fleet`, `aegis-merchant`, `aegis-vault` v1 and `Pinned` v2), `30` successful transaction hashes (`ledgers 6524375 to 6524409`), and `evidence.onLedgerRace` with the failed duplicate transaction (`AlreadyPaid` #22).
- `evidence/testnet/benchmark.json`: Live Soroban `simulateTransaction` host CPU/write/fee measurements for Ed25519 and ML-DSA-44/65/87.
