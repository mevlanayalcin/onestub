# AegisPQ

**Pay each invoice once, even when an AI agent crashes and retries.**

An agent sends a payment and crashes. Did the money go out? Its replacement cannot know.
If it pays again, you may pay twice. If it does not, a supplier may go unpaid.

AegisPQ is a Stellar vault that settles this on the ledger. The owner approves an invoice
once. Any number of agents may try to pay it. **Exactly one payment lands**, and every other
agent is told the invoice is already paid and can read the receipt.

**[Kill an agent mid-payment](https://mevlanayalcin.github.io/aegispq-stellar/)** in your
browser. It takes about 40 seconds on Stellar Testnet and needs no wallet. Or watch the
[49-second video](https://mevlanayalcin.github.io/aegispq-stellar/demo.mp4), filmed from a real
run.

[![Two invoices, each stamped paid once. Agent A paid invoice 1042 and died; agent B was refused. Both agents paid invoice 1043 at once and one was refused.](docs/demo.png)](https://mevlanayalcin.github.io/aegispq-stellar/)

## How to run

You need [Node.js](https://nodejs.org) 22 or newer. No Rust, wallet, keys or environment
variables.

```bash
git clone https://github.com/mevlanayalcin/aegispq-stellar
cd aegispq-stellar
npm install
npm run demo:live
```

This opens **your own vault** on Stellar Testnet and runs two scenes against it:

- **Invoice 1042.** Agent A runs in its own process and is killed with `SIGKILL` the moment its
  payment is sent. Agent B starts, knows nothing about A, and tries to pay.
- **Invoice 1043.** Both agents pay at the same moment. Both transactions reach the ledger. One
  pays and the other fails there.

The end of a real run, without the explorer links it prints for each transaction:

```
Invoice 1042: agent A dies while paying
  Agent A (process 402408) sent the payment and was killed before it heard back
  The payment landed anyway, in ledger 6524836. Nobody was listening
  Agent B (process 402425) took over, tried to pay, and was told: already paid

Invoice 1043: both agents pay at once
  Agent A paid in ledger 6524837
  Agent B was refused in ledger 6524837: AlreadyPaid (#22)

PASS  2 invoices, 4 attempts, 2 payments (37s)
      The vault spent 2 XLM and the supplier has 2 XLM.
```

To also run the contract tests, install [Rust](https://rustup.rs) (the pinned
toolchain installs itself) and use:

| Command | What it does |
|---|---|
| `./tests/verify.sh` | Every check in one PASS / FAIL / SKIPPED table, including the recorded Testnet transactions |
| `./scripts/demo.sh` | Offline demo: build, contract tests, policy dry run, cost table |
| `npm run dev -w @aegispq/web` | The web page on localhost |

Optional variables are listed in [Configuration](#configuration). Agents can start from
[`AGENTS.md`](AGENTS.md).

## Who it is for

**Teams that let software pay their bills**: a company whose agents pay API, compute and
contractor invoices, a DAO that pays grants from a job queue, or a platform that runs
payment agents for its customers.

These jobs get retried. Queues redeliver, containers restart, RPC calls time out. The
usual fix is a database of idempotency keys, which every worker has to reach and trust.
AegisPQ puts the check where the money is, so two agents that share nothing still cannot
pay twice.

| | Agent holds a key | Spending-limit wallet | AegisPQ |
|---|---|---|---|
| A stolen agent key can drain the treasury | Yes | Up to the limit | Only approved invoices, to approved merchants, up to the limit |
| Two agents can pay the same invoice | Yes | Yes, within the limit | No |
| A replacement agent can learn the outcome | Only from your own database | Only from your own database | From the vault and the merchant's receipt |
| Taking over the owner needs | One Ed25519 key | Usually one key | An ML-DSA key **and** a classical key |

**What it costs.** On Testnet a payment cost the agent 0.0436 XLM and a refused duplicate
0.0017 XLM. A second vault that shares the same code cost 0.20 XLM. The first one cost
13.5 XLM, almost all of it about 30 days of rent for the shared contract code. Owner actions
pay that rent. Agents never do.

## How it works

1. **The owner approves an invoice**: merchant, invoice number, amount, deadline and which
   agents may pay it. This needs two signatures, ML-DSA-65 (post-quantum) and Ed25519.
2. **The owner gives each agent a session**: a cap per payment, a cap per 24 hours,
   allowed merchants and an expiry. A session can be frozen or revoked at once.
3. **An agent pays** with its own ordinary Stellar key. The vault marks the invoice paid and
   moves the money in the same transaction, or does neither.
4. **A second attempt is refused** with `AlreadyPaid`, whichever agent makes it.
5. **The second agent recovers.** The SDK's `payInvoice` checks the vault's record after any
   failure and returns `alreadyPaid` with the receipt. This works even when the agent's session
   has expired. The CLI and the MCP server use the same function.

An invoice is identified by `(vault, merchant, invoice number)`. Changing the amount, the
agent or the nonce does not make it a new invoice.

The merchant can be a contract that keeps its own receipt book, any other contract, or a
plain `G...` account. The invoice number travels inside the destination address (`W...` or
`M...`), so the merchant can match the payment without a memo.

## What is new here

- **Exactly-once settlement for agents that do not trust each other.** Most agent wallets
  limit how much an agent spends. This one also limits how many times a bill is paid.
- **The refusal is on the ledger.** Both agents pass simulation against the same unpaid
  state, and the network itself picks the winner.
- **Four features Stellar shipped in 2026:** ML-DSA verification (CAP-87) for the
  owner, muxed contract addresses (CAP-84) as invoice numbers, shared executables
  (CAP-85) to upgrade many vaults behind a timelock, and delegated authorization
  (CAP-71) for direct token transfers.

## On Testnet

Protocol 30, ledgers 6524375 to 6524409. The full record is in
[`evidence/testnet/proof.json`](evidence/testnet/proof.json), and
`node scripts/check-testnet-proof.mjs --live` checks all 30 successful transactions and the
refused one against the network.

| Contract | Address |
|---|---|
| Vault | [`CC7BFUF3TTGWKYDVNBURIN6M3JFLXAQHFNH3CQGUQSFECSUHSUGVPFXG`](https://stellar.expert/explorer/testnet/contract/CC7BFUF3TTGWKYDVNBURIN6M3JFLXAQHFNH3CQGUQSFECSUHSUGVPFXG) |
| Second vault, opted out of fleet upgrades | [`CDMXRPHMWP3TTLEZ2B6IRK7PYIFJ4VAQ4K35RQWS5W7IJAFQIEEAOQ36`](https://stellar.expert/explorer/testnet/contract/CDMXRPHMWP3TTLEZ2B6IRK7PYIFJ4VAQ4K35RQWS5W7IJAFQIEEAOQ36) |
| Merchant with a receipt book | [`CD2F6R5ZCEBGASV3NGHMNYTSDLBVQRIZWKMFCTY5C34VPRTBJKYZAOOD`](https://stellar.expert/explorer/testnet/contract/CD2F6R5ZCEBGASV3NGHMNYTSDLBVQRIZWKMFCTY5C34VPRTBJKYZAOOD) |
| Fleet manager | [`CDNKVTGVT65UADZCPAJ24YIMYYNODJSRQ5WMYBQT3V4YWPNQAUSBLUG4`](https://stellar.expert/explorer/testnet/contract/CDNKVTGVT65UADZCPAJ24YIMYYNODJSRQ5WMYBQT3V4YWPNQAUSBLUG4) |

| Step | Result | Ledger | Transaction |
|---|---|---|---|
| Owner approves invoice 1 (ML-DSA-65 + Ed25519) | Success | 6524384 | [`c2897cd6...b978`](https://stellar.expert/explorer/testnet/tx/c2897cd675d9e5b693cf9f6245252848c75bcaf56cbcc4d90f54f0707f47b978) |
| Agent A pays invoice 1 | Success | 6524387 | [`36db96b5...e3bd`](https://stellar.expert/explorer/testnet/tx/36db96b5211f0fbd6fc13305d2619fb639a1bf88d3a53cb42a224728f4f8e3bd) |
| Owner freezes agent B | Success | 6524390 | [`7fd4c494...c3b2`](https://stellar.expert/explorer/testnet/tx/7fd4c494cae8d5d6829225640c35fca73dac2eb5f070f1df86773599d060c3b2) |
| Agent C pays a plain `G...` account | Success | 6524407 | [`d3a027b0...3f89`](https://stellar.expert/explorer/testnet/tx/d3a027b0c6d8f4c9695c35d34123f5c75735f99ddfe769b8f30afd071b353f89) |
| **Race for invoice 5: agent C** | **Paid** | 6524409 | [`b32988fc...58a8`](https://stellar.expert/explorer/testnet/tx/b32988fc4e40c5ce0e024a723610d5a3eaa317dd2517f01669c083fbbaf258a8) |
| **Race for invoice 5: agent D** | **Refused, `AlreadyPaid (#22)`** | 6524409 | [`1cbf4210...2b4c`](https://stellar.expert/explorer/testnet/tx/1cbf421037b86775422609f4674f9da0cd3aca2f2a02b1d00acd9d50162a2b4c) |
| Fleet upgrade proposed | Success | 6524397 | [`911ff444...5404`](https://stellar.expert/explorer/testnet/tx/911ff4448692a2ef813bcaa6e268c41c413b36bac50e47bbd6bb5f52b6225404) |
| Fleet upgrade executed after the timelock | Success | 6524400 | [`15b9ba55...485a`](https://stellar.expert/explorer/testnet/tx/15b9ba55f37688cf598b934324f0a0d9fd1e1212d777b3113cd37ddb4835485a) |
| Second vault pins its own code | Success | 6524392 | [`a08a9bb4...2c55`](https://stellar.expert/explorer/testnet/tx/a08a9bb43a8b93b2b59652af71e3d7a5815e1700d8743b3720b3f6dd13142c55) |

The wasm build is reproducible. Run `stellar contract build` in `contracts/aegis-vault`
with stellar-cli 30.0.1 and compare the hash with `336ff1f43424f1d6c35ad2a5d3f0b96ba8e87fe5b9c98e7c7fa2b8ec9564fda7`.

### Cost of a post-quantum owner

Host cost from Testnet RPC simulation ([`benchmark.json`](evidence/testnet/benchmark.json)):

| Signature and call | Public key (B) | Signature (B) | CPU instructions | Resource fee (stroops) |
|---|---|---|---|---|
| Ed25519 agent, `settle_invoice` | 32 | 64 | 3,283,694 | 302,523 |
| Ed25519 depositor, `deposit_muxed` | 32 | 64 | 1,262,603 | 155,255 |
| ML-DSA-44 + Ed25519 owner, `set_budget` | 1,312 | 2,420 | 4,417,014 | 18,682 |
| ML-DSA-65 + Ed25519 owner, `set_budget` | 1,952 | 3,309 | 5,476,088 | 21,397 |
| ML-DSA-87 + Ed25519 owner, `set_budget` | 2,592 | 4,627 | 7,203,776 | 25,343 |

The owner signs rarely and pays for ML-DSA. Agents sign often and use Ed25519, so a
payment stays cheap.

## Use it from an agent

The MCP server gives an agent four tools: `get_budget`, `dry_run_policy`,
`submit_payment` and `get_receipt`. It loads only the agent's key, never the owner's.

```bash
npm run build
AEGISPQ_KEYSTORE=./keystore node packages/mcp/dist/index.js
```

From the command line, with your own Testnet vault. Here the merchant is any funded
`G...` account:

```bash
alias aegispq="node packages/cli/dist/index.js"
aegispq keygen --out ./keystore                    # owner, co-signer and agent keys
aegispq deploy --keystore ./keystore --fund        # prints the vault and token addresses
export VAULT=C... TOKEN=C... AGENT=G... MERCHANT=G...

aegispq session register --vault $VAULT --keystore ./keystore --delegate $AGENT \
  --per-tx-cap 10000000 --epoch-limit 50000000 --tokens $TOKEN --destinations $MERCHANT
aegispq approve --vault $VAULT --keystore ./keystore --merchant $MERCHANT --invoice 1 \
  --token $TOKEN --amount 10000000 --deadline $(($(date +%s) + 3600)) --agents $AGENT
aegispq settle --vault $VAULT --keystore ./keystore --merchant $MERCHANT --invoice 1 --amount 10000000
aegispq settle --vault $VAULT --keystore ./keystore --merchant $MERCHANT --invoice 1 --amount 10000000
```

The first `settle` pays. The second prints `invoice 1 is already settled; it was not paid
again` and exits 0.

`aegispq --help` lists the rest: freezing, budgets, receipts and revocation.

## Repository

| Path | What it is |
|---|---|
| `contracts/aegis-vault` | The vault: owner signatures, agent sessions, invoice accounting |
| `contracts/aegis-merchant` | Reference merchant with a write-once receipt book |
| `contracts/aegis-fleet` | Deploys vaults and upgrades them behind a timelock |
| `packages/sdk` | TypeScript SDK: signing, transaction building, safe retries, the live demo |
| `packages/cli`, `packages/mcp` | Command line and MCP server |
| `apps/web` | The web page |

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) explains the design,
[`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) lists 21 threats with a test for each, and
[`docs/VERIFICATION.md`](docs/VERIFICATION.md) has the test results.

## What is not done

- **Not audited.** Testnet only, with Testnet XLM that has no value.
- **One token per vault.** The vaults here use XLM. Any Stellar Asset Contract token should
  work, but only XLM has been run on Testnet.
- **No x402 endpoint yet.** An agent pays an approved invoice, not an HTTP 402 response.
- **Delegated token transfers (CAP-71) are unit-tested only.** The Testnet payments use
  `settle_invoice`.
- **The daily cap uses a fixed 24-hour window**, so an agent can spend up to twice the cap
  across a window boundary. The vault budget still holds.

## Configuration

Everything has a default. None of these is a secret.

| Variable | Default | Purpose |
|---|---|---|
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | RPC endpoint for the live demo and checks |
| `STELLAR_HORIZON_URL` | `https://horizon-testnet.stellar.org` | Horizon endpoint for older transactions |
| `AEGISPQ_OFFLINE` | unset | `1` skips every network check |
| `AEGISPQ_KEYSTORE` | unset | Agent keystore for the MCP server's `submit_payment` |
| `AEGISPQ_STATE` | unset | Offline vault state file for the MCP server |
| `AEGISPQ_MAX_PER_TX` | unset | Extra per-payment ceiling in stroops, enforced by the MCP server |

## License

MIT, see [`LICENSE`](LICENSE). Built by [@mevlanayalcin](https://github.com/mevlanayalcin)
for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit).
