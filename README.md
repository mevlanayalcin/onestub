# Onestub

**Pay each invoice once, even when an AI agent crashes and retries.**

An agent sends a payment and crashes. Did the money go out? Its replacement cannot know.
If it pays again, you may pay twice. If it does not, a supplier may go unpaid.

Onestub is a Stellar vault that settles this on the ledger. The owner approves an invoice
once. Any number of agents may try to pay it. **Exactly one payment lands**, and every other
agent is told the invoice is already paid and can read the receipt.

A stub is the part of a cheque you keep to show it was paid. Here every invoice gets one.

**[Kill an agent mid-payment](https://mevlanayalcin.github.io/onestub/)** in your
browser. It takes about 40 seconds on Stellar Testnet and needs no wallet. Or watch the
[48-second video](https://mevlanayalcin.github.io/onestub/demo.mp4), filmed from a real
run.

[![Two invoices, each stamped paid once. Agent A paid invoice 1042 and died; agent B was refused. Both agents paid invoice 1043 at once and one was refused.](docs/demo.png)](https://mevlanayalcin.github.io/onestub/)

## How to run

You need [Node.js](https://nodejs.org) 22 or newer. No Rust, wallet, keys or environment
variables.

```bash
git clone https://github.com/mevlanayalcin/onestub
cd onestub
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
  Agent A (process 739079) sent the payment and was killed before it heard back
  The payment landed anyway, in ledger 6527136. Nobody was listening
  Agent B (process 739150) took over, tried to pay, and was told: already paid

Invoice 1043: both agents pay at once
  Agent A paid in ledger 6527137
  Agent B was refused in ledger 6527137: AlreadyPaid (#22)

PASS  2 invoices, 4 attempts, 2 payments (40s)
      The vault spent 2 XLM and the supplier has 2 XLM.
```

To also run the contract tests, install [Rust](https://rustup.rs) (the pinned
toolchain installs itself) and use:

| Command | What it does |
|---|---|
| `./tests/verify.sh` | Every check in one PASS / FAIL / SKIPPED table, including the recorded Testnet transactions |
| `./scripts/demo.sh` | Offline demo: build, contract tests, policy dry run, cost table |
| `npm run dev -w @onestub/web` | The web page on localhost |

Optional variables are listed in [Configuration](#configuration). Agents can start from
[`AGENTS.md`](AGENTS.md).

## Who it is for

**Teams that let software pay their bills**: a company whose agents pay API, compute and
contractor invoices, a DAO that pays grants from a job queue, or a platform that runs
payment agents for its customers.

These jobs get retried. Queues redeliver, containers restart, RPC calls time out. The
usual fix is a database of idempotency keys, which every worker has to reach and trust.
Onestub puts the check where the money is, so two agents that share nothing still cannot
pay twice.

| | Agent holds a key | Spending-limit wallet | Onestub |
|---|---|---|---|
| A stolen agent key can drain the treasury | Yes | Up to the limit | Only approved invoices, to approved merchants, up to the limit |
| Two agents can pay the same invoice | Yes | Yes, within the limit | No |
| A replacement agent can learn the outcome | Only from your own database | Only from your own database | From the vault and the merchant's receipt |
| Taking over the owner needs | One Ed25519 key | Usually one key | An ML-DSA key **and** a classical key |

**What it costs.** On Testnet a payment cost the agent 0.0453 XLM and a refused duplicate
0.0017 XLM. A second vault that shares the same code cost 0.21 XLM. The first one cost
14.0 XLM, almost all of it about 30 days of rent for the shared contract code. Owner actions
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

- **The vault does the refusing, not the agent.** A library can stop double payments too, as long
  as every sender uses it. Here the money sits behind the rule: an agent with a bug, another
  codebase or a stolen key still cannot pay an invoice twice, or pay one nobody approved.
- **The refusal is on the ledger.** Both agents pass simulation against the same unpaid
  state, and the network itself picks the winner.
- **Four features Stellar shipped in 2026:** ML-DSA verification (CAP-87) for the
  owner, muxed contract addresses (CAP-84) as invoice numbers, shared executables
  (CAP-85) to upgrade many vaults behind a timelock, and delegated authorization
  (CAP-71) for direct token transfers.

## On Testnet

Protocol 30, ledgers 6527061 to 6527095. The full record is in
[`evidence/testnet/proof.json`](evidence/testnet/proof.json), and
`node scripts/check-testnet-proof.mjs --live` checks all 30 successful transactions and the
refused one against the network.

| Contract | Address |
|---|---|
| Vault | [`CBR3TRAU7DWUHGNV6FICKQWEIU76DDKGGULHZBOHLGCHAF3Q54ROFYHA`](https://stellar.expert/explorer/testnet/contract/CBR3TRAU7DWUHGNV6FICKQWEIU76DDKGGULHZBOHLGCHAF3Q54ROFYHA) |
| Second vault, opted out of fleet upgrades | [`CCD4KAFVJPYBH4K54JROF5VV6AZI6DI6MOWEAATK4H75HBYCVNXJIPMC`](https://stellar.expert/explorer/testnet/contract/CCD4KAFVJPYBH4K54JROF5VV6AZI6DI6MOWEAATK4H75HBYCVNXJIPMC) |
| Merchant with a receipt book | [`CA3LL52N5Z65IQUNZ7HOOOMIWAK6FVUCLB2PMGHLRXE5LNJOYWP33AQK`](https://stellar.expert/explorer/testnet/contract/CA3LL52N5Z65IQUNZ7HOOOMIWAK6FVUCLB2PMGHLRXE5LNJOYWP33AQK) |
| Fleet manager | [`CBANBQ7LOTRXNJXQPRZXA3CU6CZCFVL7FZDEDBXYIMKZG3IJNGNB5ZLS`](https://stellar.expert/explorer/testnet/contract/CBANBQ7LOTRXNJXQPRZXA3CU6CZCFVL7FZDEDBXYIMKZG3IJNGNB5ZLS) |

| Step | Result | Ledger | Transaction |
|---|---|---|---|
| Owner approves invoice 1 (ML-DSA-65 + Ed25519) | Success | 6527070 | [`35ccf057...f8a9`](https://stellar.expert/explorer/testnet/tx/35ccf057f5f0117d6b0f70f8ba0be8fd14b9b2f9671bf2781cb1ae57a67bf8a9) |
| Agent A pays invoice 1 | Success | 6527073 | [`5f642f8f...4476`](https://stellar.expert/explorer/testnet/tx/5f642f8fb134b02362659930f9654ab2895459d9a08a8652ebe1e3f10fcf4476) |
| Owner freezes agent B | Success | 6527076 | [`e22ea115...9b55`](https://stellar.expert/explorer/testnet/tx/e22ea115960a8550db6cc3dcd922086f263ced0d76a2c4d46023c7ae58919b55) |
| Agent C pays a plain `G...` account | Success | 6527093 | [`6a4c5927...3a72`](https://stellar.expert/explorer/testnet/tx/6a4c59270c7413865ad4f797f2aacc7af42962f14ad1286b4fc2c99194a53a72) |
| **Race for invoice 5: agent C** | **Paid** | 6527095 | [`1bc02db2...84c2`](https://stellar.expert/explorer/testnet/tx/1bc02db23e24ab82215287b5aa9f68e4782b38c8dfad316c9995f6c43c3884c2) |
| **Race for invoice 5: agent D** | **Refused, `AlreadyPaid (#22)`** | 6527095 | [`bc2c9ed4...3fee`](https://stellar.expert/explorer/testnet/tx/bc2c9ed48695e4c4e89027b4a4be41d024f017d417bd1b3f67dd4ad20d833fee) |
| Fleet upgrade proposed | Success | 6527083 | [`ba0f0f47...e615`](https://stellar.expert/explorer/testnet/tx/ba0f0f471c956860ee04f245cdfb57859120f2e81ffbe6f69e12820b010ae615) |
| Fleet upgrade executed after the timelock | Success | 6527086 | [`0a35979e...459b`](https://stellar.expert/explorer/testnet/tx/0a35979efdbbbda27d1ad3aba12fc3d9fcddda1d00e7499da84a341706ab459b) |
| Second vault pins its own code | Success | 6527078 | [`5a3cfa35...0254`](https://stellar.expert/explorer/testnet/tx/5a3cfa357e08ae6d2bf234cc38d8080a88f2a67946f3618bc6274ec4be9d0254) |

The wasm build is reproducible. Run `stellar contract build` in `contracts/onestub-vault`
with stellar-cli 30.0.1 and compare the hash with `6d4102997c65ab8e4947a3db5bc29909b1fd5aafdf8bc2834475daffbc587dbc`.

### Cost of a post-quantum owner

Host cost from Testnet RPC simulation ([`benchmark.json`](evidence/testnet/benchmark.json)):

| Signature and call | Public key (B) | Signature (B) | CPU instructions | Resource fee (stroops) |
|---|---|---|---|---|
| Ed25519 agent, `settle_invoice` | 32 | 64 | 3,276,722 | 313,888 |
| Ed25519 depositor, `deposit_muxed` | 32 | 64 | 1,258,303 | 161,009 |
| ML-DSA-44 + Ed25519 owner, `set_budget` | 1,312 | 2,420 | 4,415,817 | 18,683 |
| ML-DSA-65 + Ed25519 owner, `set_budget` | 1,952 | 3,309 | 5,474,891 | 21,399 |
| ML-DSA-87 + Ed25519 owner, `set_budget` | 2,592 | 4,627 | 7,202,579 | 25,344 |

The owner signs rarely and pays for ML-DSA. Agents sign often and use Ed25519, so a
payment stays cheap.

## Use it from an agent

The MCP server gives an agent four tools: `get_budget`, `dry_run_policy`,
`submit_payment` and `get_receipt`. It loads only the agent's key, never the owner's.

```bash
npm run build
ONESTUB_KEYSTORE=./keystore node packages/mcp/dist/index.js
```

From the command line, with your own Testnet vault. Here the merchant is any funded
`G...` account:

```bash
alias onestub="node packages/cli/dist/index.js"
onestub keygen --out ./keystore                    # owner, co-signer and agent keys
onestub deploy --keystore ./keystore --fund        # prints the vault and token addresses
export VAULT=C... TOKEN=C... AGENT=G... MERCHANT=G...

onestub session register --vault $VAULT --keystore ./keystore --delegate $AGENT \
  --per-tx-cap 10000000 --epoch-limit 50000000 --tokens $TOKEN --destinations $MERCHANT
onestub approve --vault $VAULT --keystore ./keystore --merchant $MERCHANT --invoice 1 \
  --token $TOKEN --amount 10000000 --deadline $(($(date +%s) + 3600)) --agents $AGENT
onestub settle --vault $VAULT --keystore ./keystore --merchant $MERCHANT --invoice 1 --amount 10000000
onestub settle --vault $VAULT --keystore ./keystore --merchant $MERCHANT --invoice 1 --amount 10000000
```

The first `settle` pays. The second prints `invoice 1 is already settled; it was not paid
again` and exits 0.

`onestub --help` lists the rest: freezing, budgets, receipts and revocation.

## Repository

| Path | What it is |
|---|---|
| `contracts/onestub-vault` | The vault: owner signatures, agent sessions, invoice accounting |
| `contracts/onestub-merchant` | Reference merchant with a write-once receipt book |
| `contracts/onestub-fleet` | Deploys vaults and upgrades them behind a timelock |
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
| `ONESTUB_OFFLINE` | unset | `1` skips every network check |
| `ONESTUB_KEYSTORE` | unset | Agent keystore for the MCP server's `submit_payment` |
| `ONESTUB_STATE` | unset | Offline vault state file for the MCP server |
| `ONESTUB_MAX_PER_TX` | unset | Extra per-payment ceiling in stroops, enforced by the MCP server |

## License

MIT, see [`LICENSE`](LICENSE). Built by [@mevlanayalcin](https://github.com/mevlanayalcin)
for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit).

This project was called AegisPQ until 30 December 2026. It was renamed because another entry has
the same name.
