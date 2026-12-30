/**
 * Live Testnet deployment and the demo's two scenes: an agent that dies while it
 * is paying, and two agents that pay at once.
 *
 * One implementation serves `npm run demo:live`, the CLI and the web app. It
 * runs in a browser or in Node, makes throwaway keys in memory, funds them with
 * Friendbot and never writes a secret anywhere.
 */

import {
  Address,
  Asset,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import type { MlDsaLevel } from "./constants.js";
import { fromHex, keygen } from "./crypto.js";
import { decodeVaultState } from "./decode.js";
import { invoiceDestination } from "./muxed.js";
import { payInvoice, type PaymentOutcome } from "./pay.js";
import { networkConfig, SorobanClient, type NetworkConfig } from "./rpc.js";
import { classicalKey, mlDsaPublicKey } from "./scval.js";
import {
  addressArg,
  approveCall,
  i128Arg,
  invokeOperation,
  merchantBalanceCall,
  registerSessionCall,
  settleCall,
  signAccountAuthorization,
  signRootAuthorization,
  stringArg,
  type ContractCall,
} from "./tx.js";
import { RELEASE_WASM } from "./release.js";

const FRIENDBOT = "https://friendbot.stellar.org";
const FEE = "100000";
const POLL_MS = 700;
const POLL_LIMIT = 90;
const AUTH_LEDGERS = 200;

/** The two invoices the demo pays, 1 XLM each. */
export const DEMO_INVOICES = { crash: 1042n, race: 1043n } as const;
export const DEMO_AMOUNT = 10_000_000n;

export interface DemoStep {
  id: "accounts" | "vault" | "merchant" | "approve" | "sessions" | "fund";
  status: "running" | "done";
  txHash?: string;
}

export interface Demo {
  config: NetworkConfig;
  vault: string;
  merchant: string;
  token: string;
  workers: { A: Keypair; B: Keypair };
}

export interface RaceEntry {
  worker: "A" | "B";
  txHash: string;
  ledger: number;
  feeStroops: string;
}

export interface RaceOutcome {
  winner: RaceEntry;
  /** Included in a ledger and refused there, not only in a simulation. */
  loser: RaceEntry & { contractError: number | null };
}

interface FinalTransaction {
  hash: string;
  succeeded: boolean;
  ledger: number;
  feeStroops: string;
  returnValue?: xdr.ScVal;
  contractError: number | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function serverFor(config: NetworkConfig): rpc.Server {
  return new rpc.Server(config.rpcUrl, { allowHttp: config.rpcUrl.startsWith("http://") });
}

/** Create and fund a Testnet account. An account that already exists is fine. */
export async function fundWithFriendbot(publicKey: string): Promise<void> {
  let reason = "";
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(publicKey)}`);
      if (response.ok) return;
      reason = `HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`;
      if (/op_already_exists|already funded/i.test(reason)) return;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    await sleep(1500 * attempt);
  }
  throw new Error(`Friendbot could not fund ${publicKey}: ${reason}`);
}

async function accountFor(server: rpc.Server, publicKey: string) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await server.getAccount(publicKey);
    } catch (error) {
      if (attempt >= 20) throw error;
      await sleep(POLL_MS);
    }
  }
}

async function prepare(
  server: rpc.Server,
  config: NetworkConfig,
  source: Keypair,
  operation: xdr.Operation,
) {
  const account = await accountFor(server, source.publicKey());
  const built = new TransactionBuilder(account, {
    fee: FEE,
    networkPassphrase: config.passphrase,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(built);
  prepared.sign(source);
  return prepared;
}

/** The first contract error number in a failed transaction's diagnostics. */
export function contractErrorCode(events: xdr.DiagnosticEvent[] | undefined): number | null {
  for (const event of events ?? []) {
    const match = /Error\(Contract, #(\d+)\)|"contract":\s*"?(\d+)/.exec(
      JSON.stringify(event, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    );
    if (match) return Number(match[1] ?? match[2]);
  }
  return null;
}

async function send(
  server: rpc.Server,
  transaction: Awaited<ReturnType<typeof prepare>>,
): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const sent = await server.sendTransaction(transaction);
    if (sent.status === "ERROR") {
      throw new Error(`transaction ${sent.hash} was not accepted by the network`);
    }
    if (sent.status !== "TRY_AGAIN_LATER") return sent.hash;
    await sleep(1500);
  }
  throw new Error("the network kept asking to retry later");
}

async function settled(server: rpc.Server, hash: string): Promise<FinalTransaction> {
  for (let attempt = 0; attempt < POLL_LIMIT; attempt += 1) {
    const response = await server.getTransaction(hash);
    if (response.status !== "NOT_FOUND") {
      const succeeded = response.status === "SUCCESS";
      return {
        hash,
        succeeded,
        ledger: response.ledger,
        feeStroops: response.resultXdr.feeCharged.toString(),
        returnValue: succeeded ? response.returnValue : undefined,
        contractError: succeeded ? null : contractErrorCode(response.diagnosticEventsXdr),
      };
    }
    await sleep(POLL_MS);
  }
  throw new Error(`timed out waiting for transaction ${hash}`);
}

async function submit(
  server: rpc.Server,
  config: NetworkConfig,
  source: Keypair,
  operation: xdr.Operation,
  label: string,
): Promise<FinalTransaction> {
  const result = await settled(
    server,
    await send(server, await prepare(server, config, source, operation)),
  );
  if (!result.succeeded) throw new Error(`${label} failed in transaction ${result.hash}`);
  return result;
}

/** Upload a release wasm if the network does not hold it, then instantiate it. */
async function deployContract(params: {
  server: rpc.Server;
  config: NetworkConfig;
  source: Keypair;
  release: { hash: string; load: () => Promise<Uint8Array> };
  constructorArgs: xdr.ScVal[];
  label: string;
}): Promise<{ contract: string; result: FinalTransaction }> {
  const { server, config, source, release, label } = params;
  const code = await server.getLedgerEntries(
    xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: fromHex(release.hash) })),
  );
  if (code.entries.length === 0) {
    await submit(
      server,
      config,
      source,
      Operation.uploadContractWasm({ wasm: (await release.load()) }),
      `${label} upload`,
    );
  }
  const result = await submit(
    server,
    config,
    source,
    Operation.createCustomContract({
      address: Address.fromString(source.publicKey()),
      wasmHash: fromHex(release.hash),
      constructorArgs: params.constructorArgs,
      salt: globalThis.crypto.getRandomValues(new Uint8Array(32)),
    }),
    label,
  );
  if (!result.returnValue) throw new Error(`${label} returned no address`);
  const contract = Address.fromScVal(result.returnValue).toString();
  if (!StrKey.isValidContract(contract)) throw new Error(`${label} returned ${contract}`);
  return { contract, result };
}

/** Deploy a vault owned by an ML-DSA root key and an Ed25519 co-signer. */
export async function deployVault(params: {
  config: NetworkConfig;
  source: Keypair;
  level: MlDsaLevel;
  mlDsaPublicKey: Uint8Array;
  cosignerPublicKey: string;
  token?: string;
  budget: bigint;
  highValueThreshold: bigint;
}): Promise<{ vault: string; token: string; txHash: string; ledger: number }> {
  const token = params.token ?? Asset.native().contractId(params.config.passphrase);
  const { contract, result } = await deployContract({
    server: serverFor(params.config),
    config: params.config,
    source: params.source,
    release: RELEASE_WASM.vault,
    constructorArgs: [
      mlDsaPublicKey(params.level, params.mlDsaPublicKey),
      classicalKey("Ed25519", StrKey.decodeEd25519PublicKey(params.cosignerPublicKey)),
      addressArg(token),
      i128Arg(params.budget),
      i128Arg(params.highValueThreshold),
      stringArg("onestub-vault-v1"),
    ],
    label: "vault deployment",
  });
  return { vault: contract, token, txHash: result.hash, ledger: result.ledger };
}

/** Move tokens from the source account into a vault. */
export async function fundVault(params: {
  config: NetworkConfig;
  source: Keypair;
  vault: string;
  token: string;
  amount: bigint;
}): Promise<{ txHash: string; ledger: number }> {
  const result = await submit(
    serverFor(params.config),
    params.config,
    params.source,
    Operation.invokeContractFunction({
      contract: params.token,
      function: "transfer",
      args: [
        addressArg(params.source.publicKey()),
        addressArg(params.vault),
        i128Arg(params.amount),
      ],
    }),
    "vault funding",
  );
  return { txHash: result.hash, ledger: result.ledger };
}

/** Deploy the reference merchant, which keeps a write-once receipt book. */
export async function deployMerchant(params: {
  config: NetworkConfig;
  source: Keypair;
  token: string;
}): Promise<{ merchant: string; txHash: string; ledger: number }> {
  const { contract, result } = await deployContract({
    server: serverFor(params.config),
    config: params.config,
    source: params.source,
    release: RELEASE_WASM.merchant,
    constructorArgs: [addressArg(params.source.publicKey()), addressArg(params.token)],
    label: "merchant deployment",
  });
  return { merchant: contract, txHash: result.hash, ledger: result.ledger };
}

/**
 * Prepare one settlement per worker against the same unpaid state, submit them
 * together and wait for both. Both transactions pass simulation, so the ledger
 * itself has to pick the winner.
 */
export async function raceSettlement(params: {
  config: NetworkConfig;
  vault: string;
  merchant: string;
  invoiceId: bigint;
  amount: bigint;
  workers: { A: Keypair; B: Keypair };
}): Promise<RaceOutcome> {
  const { config, vault, invoiceId, amount, workers } = params;
  const server = serverFor(config);
  const { sequence } = await server.getLatestLedger();
  const merchant = invoiceDestination(params.merchant, invoiceId);
  const names = ["A", "B"] as const;

  const prepared = await Promise.all(
    names.map(async (name) => {
      const keypair = workers[name];
      const call = settleCall({ vault, worker: keypair.publicKey(), merchant, invoiceId, amount });
      const auth = await signAccountAuthorization({
        call,
        keypair,
        networkPassphrase: config.passphrase,
        expirationLedger: sequence + AUTH_LEDGERS,
      });
      return prepare(server, config, keypair, invokeOperation(call, [auth]));
    }),
  );
  const hashes = await Promise.all(prepared.map((transaction) => send(server, transaction)));
  const results = await Promise.all(hashes.map((hash) => settled(server, hash)));

  const entries = results.map((result, index) => ({
    worker: names[index]!,
    txHash: result.hash,
    ledger: result.ledger,
    feeStroops: result.feeStroops,
    contractError: result.contractError,
    succeeded: result.succeeded,
  }));
  const winners = entries.filter((entry) => entry.succeeded);
  const loser = entries.find((entry) => !entry.succeeded);
  if (winners.length !== 1 || !loser) {
    throw new Error(`expected exactly one settlement, the ledger accepted ${winners.length}`);
  }
  const { succeeded: _won, contractError: _none, ...winner } = winners[0]!;
  const { succeeded: _lost, ...refused } = loser;
  return { winner, loser: refused };
}

/** Deploy a vault, approve two invoices and give two agents a capped session. */
export async function prepareDemo(
  options: { rpcUrl?: string; onStep?: (step: DemoStep) => void } = {},
): Promise<Demo> {
  const config = networkConfig("testnet", options.rpcUrl);
  const server = serverFor(config);
  const step = async <T extends { txHash: string } | void>(
    id: DemoStep["id"],
    work: () => Promise<T>,
  ): Promise<T> => {
    options.onStep?.({ id, status: "running" });
    const value = await work();
    options.onStep?.({ id, status: "done", ...(value ? { txHash: value.txHash } : {}) });
    return value;
  };

  const root = keygen("Dsa65");
  const cosigner = Keypair.random();
  const workers = { A: Keypair.random(), B: Keypair.random() };
  const token = Asset.native().contractId(config.passphrase);

  await step("accounts", async () => {
    await Promise.all(
      [cosigner, workers.A, workers.B].map((keypair) => fundWithFriendbot(keypair.publicKey())),
    );
  });

  const [{ vault }, { merchant }] = await Promise.all([
    step("vault", () =>
      deployVault({
        config,
        source: cosigner,
        level: "Dsa65",
        mlDsaPublicKey: root.publicKey,
        cosignerPublicKey: cosigner.publicKey(),
        token,
        budget: 50_000_000n,
        highValueThreshold: 20_000_000n,
      }),
    ),
    step("merchant", () => deployMerchant({ config, source: workers.A, token })),
  ]);

  const { sequence } = await server.getLatestLedger();
  const asOwner = async (call: ContractCall, source: Keypair) => {
    const auth = await signRootAuthorization({
      call,
      level: "Dsa65",
      mlDsaSecretKey: root.secretKey,
      ed25519SecretKey: cosigner.rawSecretKey(),
      networkPassphrase: config.passphrase,
      expirationLedger: sequence + AUTH_LEDGERS,
    });
    const { hash } = await submit(server, config, source, invokeOperation(call, [auth]), call.fn);
    return { txHash: hash };
  };
  const approve = (invoiceId: bigint) =>
    approveCall({
      vault,
      merchant,
      invoiceId,
      token,
      amount: DEMO_AMOUNT,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      agents: [workers.A.publicKey(), workers.B.publicKey()],
    });
  const session = (worker: Keypair) =>
    registerSessionCall({
      vault,
      delegate: worker.publicKey(),
      perTxCap: 15_000_000n,
      epochLimit: 30_000_000n,
      allowedTokens: [token],
      allowedDestinations: [merchant],
      expiryLedger: sequence + 17_280,
    });

  // An owner signature is bound to the call, not to whoever pays the fee, so
  // three fee sources let these land in two ledgers instead of five.
  await Promise.all([
    step("approve", async () => {
      const first = await asOwner(approve(DEMO_INVOICES.crash), cosigner);
      await asOwner(approve(DEMO_INVOICES.race), cosigner);
      return first;
    }),
    step("sessions", async () => {
      const [first] = await Promise.all([
        asOwner(session(workers.A), workers.A),
        asOwner(session(workers.B), workers.B),
      ]);
      return first;
    }),
  ]);
  await step("fund", () =>
    fundVault({ config, source: cosigner, vault, token, amount: 40_000_000n }),
  );
  return { config, vault, merchant, token, workers };
}

/** What an agent process needs: where to pay, what to pay, and its own key. */
export interface AgentJob {
  rpcUrl: string;
  vault: string;
  merchant: string;
  invoiceId: string;
  amount: string;
  secret: string;
}

export function agentJob(demo: Demo, agent: "A" | "B", invoiceId: bigint): AgentJob {
  return {
    rpcUrl: demo.config.rpcUrl,
    vault: demo.vault,
    merchant: demo.merchant,
    invoiceId: invoiceId.toString(),
    amount: DEMO_AMOUNT.toString(),
    secret: demo.workers[agent].secret(),
  };
}

/** The whole agent. It runs in its own process or web worker, so it can be killed. */
export function runAgent(
  job: AgentJob,
  onSent?: (txHash: string) => void,
): Promise<PaymentOutcome> {
  const worker = Keypair.fromSecret(job.secret);
  return payInvoice(
    new SorobanClient(networkConfig("testnet", job.rpcUrl), worker),
    worker,
    {
      vault: job.vault,
      merchant: job.merchant,
      invoiceId: BigInt(job.invoiceId),
      amount: BigInt(job.amount),
    },
    onSent,
  );
}

/** Follow a transaction whose sender is gone. Returns the ledger it landed in. */
export async function followTransaction(config: NetworkConfig, txHash: string): Promise<number> {
  const result = await settled(serverFor(config), txHash);
  if (!result.succeeded) throw new Error(`transaction ${txHash} failed`);
  return result.ledger;
}

/** Read the totals back from the ledger and insist on one debit per invoice. */
export async function auditDemo(demo: Demo): Promise<{ spent: bigint; received: bigint }> {
  const reader = new SorobanClient(demo.config, Keypair.random());
  const [state, balance] = await Promise.all([
    reader.read({ vault: demo.vault, fn: "get_state", args: [] }),
    reader.read(merchantBalanceCall({ merchant: demo.merchant, token: demo.token })),
  ]);
  const spent = decodeVaultState(state).spent;
  const received = BigInt(scValToNative(balance) as bigint);
  const expected = DEMO_AMOUNT * BigInt(Object.keys(DEMO_INVOICES).length);
  if (spent !== expected || received !== expected) {
    throw new Error(`expected ${expected} paid once, vault spent ${spent}, supplier has ${received}`);
  }
  return { spent, received };
}
