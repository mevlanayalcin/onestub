/**
 * Live Testnet deployment and the two-agent race.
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
import { decodeReceipt, decodeVaultState } from "./decode.js";
import { invoiceDestination } from "./muxed.js";
import { networkConfig, SorobanClient, type NetworkConfig } from "./rpc.js";
import { classicalKey, mlDsaPublicKey } from "./scval.js";
import {
  addressArg,
  approveCall,
  i128Arg,
  invokeOperation,
  merchantBalanceCall,
  merchantReceiptCall,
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

export interface RaceStep {
  id: string;
  label: string;
  status: "running" | "done";
  detail?: string;
  txHash?: string;
  ledger?: number;
}

export interface RaceEntry {
  worker: "A" | "B";
  txHash: string;
  ledger: number;
  feeStroops: string;
}

export interface RaceResult {
  vault: string;
  merchant: string;
  invoiceId: string;
  amountStroops: string;
  winner: RaceEntry;
  /** Included in a ledger and refused there, not only in a simulation. */
  loser: RaceEntry & { contractError: number | null };
  spentStroops: string;
  merchantBalanceStroops: string;
  /** What the losing agent reads back to learn the invoice is settled. */
  recovered: { amountStroops: string; firstSeenAt: string } | null;
  elapsedMs: number;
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
      stringArg("aegis-vault-v1"),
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
}): Promise<Pick<RaceResult, "winner" | "loser">> {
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

/** Deploy a fresh vault on Testnet and let two agents pay one invoice at once. */
export async function runLiveRace(
  options: { rpcUrl?: string; onStep?: (step: RaceStep) => void } = {},
): Promise<RaceResult> {
  const started = Date.now();
  const config = networkConfig("testnet", options.rpcUrl);
  const server = serverFor(config);
  const step = async <T>(
    id: string,
    label: string,
    work: () => Promise<T>,
    describe: (value: T) => Partial<RaceStep> = () => ({}),
  ): Promise<T> => {
    options.onStep?.({ id, label, status: "running" });
    const value = await work();
    options.onStep?.({ id, label, status: "done", ...describe(value) });
    return value;
  };

  const invoiceId = 1n;
  const amount = 10_000_000n;
  const budget = 50_000_000n;
  const root = keygen("Dsa65");
  const cosigner = Keypair.random();
  const workers = { A: Keypair.random(), B: Keypair.random() };

  await step(
    "keys",
    "Make an ML-DSA-65 owner key and two agent keys, fund them with Friendbot",
    async () => {
      for (const keypair of [cosigner, workers.A, workers.B]) {
        await fundWithFriendbot(keypair.publicKey());
      }
    },
    () => ({ detail: "3 Testnet accounts, keys kept in memory" }),
  );

  const token = Asset.native().contractId(config.passphrase);
  const [vault, merchant] = await Promise.all([
    step(
      "vault",
      "Deploy your vault",
      () =>
        deployVault({
          config,
          source: cosigner,
          level: "Dsa65",
          mlDsaPublicKey: root.publicKey,
          cosignerPublicKey: cosigner.publicKey(),
          token,
          budget,
          highValueThreshold: 20_000_000n,
        }),
      (value) => ({ detail: value.vault, txHash: value.txHash, ledger: value.ledger }),
    ),
    step(
      "merchant",
      "Deploy the merchant that will be paid",
      () => deployMerchant({ config, source: workers.A, token }),
      (value) => ({ detail: value.merchant, txHash: value.txHash, ledger: value.ledger }),
    ),
  ]);

  const { sequence } = await server.getLatestLedger();
  const asRoot = async (call: ContractCall, source: Keypair, label: string) =>
    submit(
      server,
      config,
      source,
      invokeOperation(call, [
        await signRootAuthorization({
          call,
          level: "Dsa65",
          mlDsaSecretKey: root.secretKey,
          ed25519SecretKey: cosigner.rawSecretKey(),
          networkPassphrase: config.passphrase,
          expirationLedger: sequence + AUTH_LEDGERS,
        }),
      ]),
      label,
    );
  const session = (delegate: Keypair) =>
    registerSessionCall({
      vault: vault.vault,
      delegate: delegate.publicKey(),
      perTxCap: 15_000_000n,
      epochLimit: 30_000_000n,
      allowedTokens: [token],
      allowedDestinations: [merchant.merchant],
      expiryLedger: sequence + 17_280,
    });

  // Owner signatures are bound to the call, not to the fee source, so three
  // different fee sources let these land in the same ledger.
  await Promise.all([
    step(
      "approve",
      "Owner approves invoice 1 for 1 XLM with ML-DSA-65 and Ed25519",
      () =>
        asRoot(
          approveCall({
            vault: vault.vault,
            merchant: merchant.merchant,
            invoiceId,
            token,
            amount,
            deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
            agents: [workers.A.publicKey(), workers.B.publicKey()],
          }),
          cosigner,
          "invoice approval",
        ),
      (value) => ({ txHash: value.hash, ledger: value.ledger }),
    ),
    ...(["A", "B"] as const).map((name) =>
      step(
        `session-${name}`,
        `Owner gives agent ${name} a capped session`,
        () => asRoot(session(workers[name]), workers[name], `agent ${name} session`),
        (value) => ({
          detail: "1.5 XLM per payment, 3 XLM per day, this merchant only",
          txHash: value.hash,
          ledger: value.ledger,
        }),
      ),
    ),
  ]);

  await step(
    "fund",
    "Fund the vault with 4 XLM",
    () => fundVault({ config, source: cosigner, vault: vault.vault, token, amount: 40_000_000n }),
    (value) => ({ txHash: value.txHash, ledger: value.ledger }),
  );

  const race = await step(
    "race",
    "Both agents submit a payment for invoice 1 at the same moment",
    () =>
      raceSettlement({
        config,
        vault: vault.vault,
        merchant: merchant.merchant,
        invoiceId,
        amount,
        workers,
      }),
    (value) => ({ detail: `agent ${value.winner.worker} paid, agent ${value.loser.worker} was refused` }),
  );

  const reader = new SorobanClient(config, workers[race.loser.worker]);
  const [state, balance, receipt] = await step(
    "recover",
    `Agent ${race.loser.worker} reads the receipt and learns the invoice is settled`,
    () =>
      Promise.all([
        reader.read({ vault: vault.vault, fn: "get_state", args: [] }),
        reader.read(merchantBalanceCall({ merchant: merchant.merchant, token })),
        reader.read(
          merchantReceiptCall({ merchant: merchant.merchant, vault: vault.vault, invoiceId }),
        ),
      ]),
  );
  const spent = decodeVaultState(state).spent;
  const received = BigInt(scValToNative(balance) as bigint);
  if (spent !== amount || received !== amount) {
    throw new Error(`expected one debit of ${amount}, vault spent ${spent}, merchant has ${received}`);
  }
  const recovered = scValToNative(receipt) ? decodeReceipt(receipt) : null;

  return {
    vault: vault.vault,
    merchant: merchant.merchant,
    invoiceId: invoiceId.toString(),
    amountStroops: amount.toString(),
    ...race,
    spentStroops: spent.toString(),
    merchantBalanceStroops: received.toString(),
    recovered: recovered && {
      amountStroops: recovered.amount.toString(),
      firstSeenAt: recovered.firstSeenAt.toString(),
    },
    elapsedMs: Date.now() - started,
  };
}
