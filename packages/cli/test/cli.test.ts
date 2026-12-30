import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Address, Keypair, Networks, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { encodeMuxedContract, invoiceDestination, SorobanClient } from "@onestub/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs, UsageError } from "../src/args.js";
import { dispatch } from "../src/index.js";
import { generateKeystore, describeKeystore } from "../src/keystore.js";

const sdkMocks = vi.hoisted(() => ({
  deployVault: vi.fn(),
  fundVault: vi.fn(),
  fundWithFriendbot: vi.fn(),
}));

vi.mock("@onestub/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@onestub/sdk")>();
  return {
    ...actual,
    deployVault: sdkMocks.deployVault,
    fundVault: sdkMocks.fundVault,
    fundWithFriendbot: sdkMocks.fundWithFriendbot,
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  sdkMocks.deployVault.mockReset();
  sdkMocks.fundVault.mockReset();
  sdkMocks.fundWithFriendbot.mockReset();
});

const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const MERCHANT = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const TOKEN = "CDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";
const WORKER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function stateFile(overrides: Record<string, unknown> = {}): string {
  const directory = mkdtempSync(join(tmpdir(), "onestub-cli-"));
  const path = join(directory, "state.json");
  writeFileSync(
    path,
    JSON.stringify({
      schema: "onestub.state.v1",
      network: "local-soroban-host",
      vault: CONTRACT,
      token: TOKEN,
      budget: "100000000",
      spent: "20000000",
      highValueThreshold: "50000000",
      ledgerSequence: 100,
      ledgerTimestamp: "1700000000",
      invoices: [
        {
          merchant: MERCHANT,
          invoiceId: "1",
          token: TOKEN,
          amount: "20000000",
          deadline: "1700086400",
          agents: [WORKER],
          status: "Paid",
          paidAt: "1700000000",
        },
        {
          merchant: MERCHANT,
          invoiceId: "2",
          token: TOKEN,
          amount: "20000000",
          deadline: "1700086400",
          agents: [WORKER],
          status: "Approved",
          paidAt: "0",
        },
      ],
      sessions: [
        {
          delegate: WORKER,
          perTxCap: "20000000",
          epochLimit: "100000000",
          windowStart: "1700000000",
          windowSpent: "20000000",
          allowedTokens: [TOKEN],
          allowedDestinations: [MERCHANT],
          expiryLedger: 10000,
          frozen: false,
          revoked: false,
        },
      ],
      receipts: [
        {
          payerVault: CONTRACT,
          invoiceId: "1",
          token: TOKEN,
          amount: "20000000",
          firstSeenAt: "1700000000",
        },
      ],
      ...overrides,
    }),
  );
  return path;
}

describe("argument parsing", () => {
  it("reads flags, booleans and the session action", () => {
    const parsed = parseArgs([
      "session",
      "register",
      "--vault",
      CONTRACT,
      "--json",
    ]);
    expect(parsed.command).toBe("session");
    expect(parsed.action).toBe("register");
    expect(parsed.flags.get("vault")).toBe(CONTRACT);
    expect(parsed.booleans.has("json")).toBe(true);
  });

  it("rejects a flag without a value", () => {
    expect(() => parseArgs(["settle", "--vault"])).toThrow(UsageError);
  });

  it("rejects a stray positional argument", () => {
    expect(() => parseArgs(["settle", "oops"])).toThrow(/positional/);
  });
});

describe("keystore", () => {
  it("writes 0600 files and never exposes a secret in its description", () => {
    const directory = mkdtempSync(join(tmpdir(), "onestub-keys-"));
    const generated = generateKeystore({ directory, level: "Dsa65" });
    expect(generated.rootPublicKey).toHaveLength(1952 * 2);
    for (const name of ["root.json", "cosigner.json", "worker.json"]) {
      const mode = statSync(join(directory, name)).mode & 0o777;
      expect(mode).toBe(0o600);
    }
    const described = describeKeystore(directory);
    const serialized = JSON.stringify(described);
    const root = JSON.parse(readFileSync(join(directory, "root.json"), "utf8"));
    expect(serialized).not.toContain(root.secretKey);
    expect(described.rootLevel).toBe("Dsa65");
  });
});

describe("muxed addresses", () => {
  it("encodes and decodes a W address", async () => {
    const encoded = await dispatch([
      "muxed",
      "--contract",
      CONTRACT,
      "--id",
      "7",
      "--json",
    ]);
    expect(encoded.exitCode).toBe(0);
    const address = (encoded.payload as { address: string }).address;
    expect(address.startsWith("W")).toBe(true);

    const decoded = await dispatch([
      "muxed",
      "--decode",
      "--address",
      address,
      "--json",
    ]);
    expect(decoded.payload).toEqual({ contract: CONTRACT, id: "7" });
  });
});

describe("dry run", () => {
  it("allows an approved invoice inside the budget", async () => {
    const result = await dispatch([
      "dry-run",
      "--state",
      stateFile(),
      "--worker",
      WORKER,
      "--merchant",
      MERCHANT,
      "--invoice",
      "2",
      "--amount",
      "20000000",
      "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toMatchObject({ allowed: true, remainingAfter: "60000000" });
  });

  it("denies a duplicate with AlreadyPaid, not a budget error", async () => {
    const result = await dispatch([
      "dry-run",
      "--state",
      stateFile(),
      "--worker",
      WORKER,
      "--merchant",
      MERCHANT,
      "--invoice",
      "1",
      "--amount",
      "20000000",
      "--json",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.payload).toMatchObject({ allowed: false, code: "AlreadyPaid", numeric: 22 });
  });

  it("denies an amount that does not match the approved terms", async () => {
    const result = await dispatch([
      "dry-run",
      "--state",
      stateFile(),
      "--worker",
      WORKER,
      "--merchant",
      MERCHANT,
      "--invoice",
      "2",
      "--amount",
      "10000000",
      "--json",
    ]);
    expect(result.payload).toMatchObject({ allowed: false, code: "AmountMismatch" });
  });

  it("decodes a valid W... muxed destination matching invoice and merchant", async () => {
    const validMerchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const path = stateFile({
      invoices: [
        {
          merchant: validMerchant,
          invoiceId: "2",
          token: TOKEN,
          amount: "20000000",
          deadline: "1700086400",
          agents: [WORKER],
          status: "Approved",
          paidAt: "0",
        },
      ],
      sessions: [
        {
          delegate: WORKER,
          perTxCap: "20000000",
          epochLimit: "100000000",
          windowStart: "1700000000",
          windowSpent: "20000000",
          allowedTokens: [TOKEN],
          allowedDestinations: [validMerchant],
          expiryLedger: 10000,
          frozen: false,
          revoked: false,
        },
      ],
    });
    const result = await dispatch([
      "dry-run",
      "--state",
      path,
      "--worker",
      WORKER,
      "--merchant",
      encodeMuxedContract(validMerchant, 2n),
      "--invoice",
      "2",
      "--amount",
      "20000000",
      "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toMatchObject({ allowed: true, remainingAfter: "60000000" });
  });

  it("denies W... muxed destination with mismatched invoice id", async () => {
    const validMerchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const result = await dispatch([
      "dry-run",
      "--state",
      stateFile(),
      "--worker",
      WORKER,
      "--merchant",
      encodeMuxedContract(validMerchant, 99n),
      "--invoice",
      "2",
      "--amount",
      "20000000",
      "--json",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.payload).toMatchObject({
      allowed: false,
      code: "MuxedIdMismatch",
      numeric: 28,
    });
  });

  it("denies a malformed W... muxed destination", async () => {
    const result = await dispatch([
      "dry-run",
      "--state",
      stateFile(),
      "--worker",
      WORKER,
      "--merchant",
      "WINVALIDMUXEDADDRESS",
      "--invoice",
      "2",
      "--amount",
      "20000000",
      "--json",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.payload).toMatchObject({
      allowed: false,
      code: "NotAMuxedContractStrkey",
      numeric: 39,
    });
  });
});

describe("receipts", () => {
  it("reads a receipt from the offline state", async () => {
    const result = await dispatch([
      "receipt",
      "--merchant",
      MERCHANT,
      "--vault",
      CONTRACT,
      "--invoice",
      "1",
      "--state",
      stateFile(),
      "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toMatchObject({ amount: "20000000" });
  });

  it("returns no receipt when queried with a mismatched merchant in offline state", async () => {
    const otherMerchant = StrKey.encodeContract(Buffer.alloc(32, 9));
    const result = await dispatch([
      "receipt",
      "--merchant",
      otherMerchant,
      "--vault",
      CONTRACT,
      "--invoice",
      "1",
      "--state",
      stateFile(),
      "--json",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.payload).toEqual({ receipt: null });
  });

  it("rejects a bundle with two debits for one invoice", async () => {
    const directory = mkdtempSync(join(tmpdir(), "onestub-bundle-"));
    const path = join(directory, "bundle.json");
    writeFileSync(
      path,
      JSON.stringify({
        receipts: [
          { vault: CONTRACT, merchant: MERCHANT, invoiceId: "1", worker: "A" },
          { vault: CONTRACT, merchant: MERCHANT, invoiceId: "1", worker: "B" },
        ],
      }),
    );
    await expect(
      dispatch(["verify-receipt", "--file", path, "--json"]),
    ).rejects.toThrow(/duplicate debit/);
  });
});

describe("live RPC read with unfunded ephemeral source", () => {
  it("runs inspect and receipt without --state or --keystore", async () => {
    const validVault = StrKey.encodeContract(Buffer.alloc(32, 1));
    const validMerchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const validToken = StrKey.encodeContract(Buffer.alloc(32, 3));
    const sym = (k: string, val: xdr.ScVal) =>
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val });
    const stateScVal = xdr.ScVal.scvMap([
      sym("budget", nativeToScVal(100_000_000n, { type: "i128" })),
      sym("high_value_threshold", nativeToScVal(50_000_000n, { type: "i128" })),
      sym("ledger_sequence", nativeToScVal(100, { type: "u32" })),
      sym("ledger_timestamp", nativeToScVal(1_700_000_000n, { type: "u64" })),
      sym("root_level", nativeToScVal(2, { type: "u32" })),
      sym("spent", nativeToScVal(20_000_000n, { type: "i128" })),
      sym("token", Address.fromString(validToken).toScVal()),
    ]).toXDR("base64");
    const remainingScVal = nativeToScVal(80_000_000n, { type: "i128" }).toXDR("base64");
    const modeScVal = nativeToScVal("ExternalRef", { type: "symbol" }).toXDR("base64");
    const receiptScVal = xdr.ScVal.scvMap([
      sym("amount", nativeToScVal(20_000_000n, { type: "i128" })),
      sym("first_seen_at", nativeToScVal(1_700_000_000n, { type: "u64" })),
      sym("invoice_id", nativeToScVal(1n, { type: "u64" })),
      sym("token", Address.fromString(validToken).toScVal()),
    ]).toXDR("base64");

    const server = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        const rpcReq = JSON.parse(body) as { id: number; method: string; params: { transaction: string } };
        if (rpcReq.method !== "simulateTransaction") {
          res.writeHead(404);
          res.end();
          return;
        }
        const parsed = TransactionBuilder.fromXDR(rpcReq.params.transaction, Networks.TESTNET);
        const op = parsed.operations[0] as { func?: { value?: { functionName?: { bytes?: Uint8Array } } } };
        const fn = Buffer.from(op?.func?.value?.functionName?.bytes ?? []).toString("utf8");
        const map: Record<string, string> = {
          get_state: stateScVal,
          get_remaining: remainingScVal,
          get_executable_mode: modeScVal,
          get_receipt: receiptScVal,
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpcReq.id,
            result: {
              latestLedger: 123,
              minResourceFee: "100",
              results: [{ xdr: map[fn] ?? xdr.ScVal.scvVoid().toXDR("base64"), auth: [] }],
            },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const rpcUrl = `http://127.0.0.1:${port}`;
    try {
      const inspected = await dispatch(["inspect", "--vault", validVault, "--rpc", rpcUrl, "--json"]);
      expect(inspected.exitCode).toBe(0);
      expect(inspected.payload).toMatchObject({
        vault: validVault,
        budget: "100000000",
        spent: "20000000",
        remaining: "80000000",
        executableMode: "ExternalRef",
      });

      const rec = await dispatch([
        "receipt",
        "--merchant",
        validMerchant,
        "--vault",
        validVault,
        "--invoice",
        "1",
        "--rpc",
        rpcUrl,
        "--json",
      ]);
      expect(rec.exitCode).toBe(0);
      expect(rec.payload).toMatchObject({
        invoiceId: "1",
        amount: "20000000",
      });
    } finally {
      server.close();
    }
  });
});

function receiptScVal(
  token: string,
  amount = 20_000_000n,
  firstSeenAt = 1_700_000_000n,
  invoiceId = 1n,
) {
  const sym = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return xdr.ScVal.scvMap([
    sym("amount", nativeToScVal(amount, { type: "i128" })),
    sym("first_seen_at", nativeToScVal(firstSeenAt, { type: "u64" })),
    sym("invoice_id", nativeToScVal(invoiceId, { type: "u64" })),
    sym("token", Address.fromString(token).toScVal()),
  ]);
}

function settlementScVal(merchant: string, token: string, invoiceId = 1n) {
  const sym = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return xdr.ScVal.scvMap([
    sym("merchant", Address.fromString(merchant).toScVal()),
    sym("invoice_id", nativeToScVal(invoiceId, { type: "u64" })),
    sym("token", Address.fromString(token).toScVal()),
    sym("amount", nativeToScVal(20_000_000n, { type: "i128" })),
    sym("paid_at", nativeToScVal(1_700_000_000n, { type: "u64" })),
    sym("spent_after", nativeToScVal(20_000_000n, { type: "i128" })),
    sym("budget", nativeToScVal(100_000_000n, { type: "i128" })),
    sym("destination", nativeToScVal(invoiceDestination(merchant, invoiceId), { type: "string" })),
    sym("receipt_recorded", xdr.ScVal.scvBool(true)),
  ]);
}

const SUCCESS_RESULT = {
  hash: "txhash",
  status: "SUCCESS" as const,
  ledger: 123,
  feeCharged: "100",
};

function tempKeystore(): { directory: string; workerPublicKey: string; cosignerPublicKey: string } {
  const directory = mkdtempSync(join(tmpdir(), "onestub-cli-keys-"));
  const summary = generateKeystore({ directory, level: "Dsa44" });
  return {
    directory,
    workerPublicKey: summary.workerPublicKey,
    cosignerPublicKey: summary.cosignerPublicKey,
  };
}

describe("settle destinations", () => {
  it("resolves C..., G..., W... and M... and rejects a mismatched id with UsageError", async () => {
    const { directory, workerPublicKey } = tempKeystore();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const account = Keypair.random().publicKey();

    const fromContract = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", merchant, "--invoice", "7", "--amount", "100", "--dry-run-only", "--json",
    ]);
    expect(fromContract.exitCode).toBe(0);
    expect(fromContract.payload).toEqual({
      call: "settle_invoice",
      args: 4,
      worker: workerPublicKey,
      destination: invoiceDestination(merchant, 7n),
    });

    const fromAccount = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", account, "--invoice", "7", "--amount", "100", "--dry-run-only", "--json",
    ]);
    expect(fromAccount.payload).toMatchObject({ destination: invoiceDestination(account, 7n) });

    const muxedContract = encodeMuxedContract(merchant, 7n);
    const fromW = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", muxedContract, "--invoice", "7", "--amount", "100", "--dry-run-only", "--json",
    ]);
    expect(fromW.payload).toMatchObject({ destination: muxedContract });

    const muxedAccount = invoiceDestination(account, 7n);
    const fromM = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", muxedAccount, "--invoice", "7", "--amount", "100", "--dry-run-only", "--json",
    ]);
    expect(fromM.payload).toMatchObject({ destination: muxedAccount });

    await expect(
      dispatch([
        "settle", "--vault", CONTRACT, "--keystore", directory,
        "--merchant", encodeMuxedContract(merchant, 8n), "--invoice", "7", "--amount", "100", "--dry-run-only", "--json",
      ]),
    ).rejects.toThrow(UsageError);
  });
});

describe("settle retry safety", () => {
  it("returns the paid submission with the settlement receipt", async () => {
    const { directory, workerPublicKey } = tempKeystore();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const token = StrKey.encodeContract(Buffer.alloc(32, 3));
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "settledhash",
      status: "SUCCESS",
      ledger: 123,
      feeCharged: "100",
      returnValue: settlementScVal(merchant, token),
    });

    const result = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", merchant, "--invoice", "1", "--amount", "20000000", "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toMatchObject({
      hash: "settledhash",
      status: "SUCCESS",
      ledger: 123,
      feeCharged: "100",
      receipt: {
        schema: "onestub.settlement.v1",
        network: "testnet",
        vault: CONTRACT,
        merchant,
        invoiceId: "1",
        destination: invoiceDestination(merchant, 1n),
        token,
        amount: "20000000",
        paidAt: "1700000000",
        budget: "100000000",
        spentAfter: "20000000",
        remaining: "80000000",
        ledger: 123,
        txHash: "settledhash",
        worker: workerPublicKey,
        feeStroops: "100",
      },
    });
    expect(result.human).toBe("settled invoice 1 in settledhash (ledger 123)");
  });

  it("returns alreadySettled with the receipt when submit throws contract error #22", async () => {
    const { directory } = tempKeystore();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const token = StrKey.encodeContract(Buffer.alloc(32, 3));
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    const submitted: unknown[] = [];
    vi.spyOn(SorobanClient.prototype, "submit").mockImplementation(async (call) => {
      submitted.push(call);
      throw new Error("simulation failed: HostError: Error(Contract, #22)");
    });
    const read = vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) =>
      call.fn === "is_paid"
        ? xdr.ScVal.scvBool(true)
        : receiptScVal(token, 20_000_000n, 1_700_000_000n, 1n),
    );

    const result = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", merchant, "--invoice", "1", "--amount", "20000000", "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toEqual({
      alreadySettled: true,
      vault: CONTRACT,
      merchant,
      invoiceId: "1",
      receipt: {
        invoiceId: "1",
        token,
        amount: "20000000",
        firstSeenAt: "1700000000",
      },
    });
    expect(result.human).toBe("invoice 1 is already settled; it was not paid again");
    expect(scValToNative((submitted[0] as { args: xdr.ScVal[] }).args[1]!)).toBe(
      invoiceDestination(merchant, 1n),
    );
    expect(read.mock.calls[0]?.[0].fn).toBe("is_paid");
    expect(read.mock.calls.some(([call]) => call.fn === "get_receipt")).toBe(true);
  });

  it("returns alreadySettled when an expired session (#16) is rejected but is_paid is true", async () => {
    const { directory } = tempKeystore();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const token = StrKey.encodeContract(Buffer.alloc(32, 3));
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("simulation failed: HostError: Error(Contract, #16)"),
    );
    const read = vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) =>
      call.fn === "is_paid"
        ? xdr.ScVal.scvBool(true)
        : receiptScVal(token, 20_000_000n, 1_700_000_000n, 1n),
    );

    const result = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", merchant, "--invoice", "1", "--amount", "20000000", "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toEqual({
      alreadySettled: true,
      vault: CONTRACT,
      merchant,
      invoiceId: "1",
      receipt: {
        invoiceId: "1",
        token,
        amount: "20000000",
        firstSeenAt: "1700000000",
      },
    });
    expect(result.human).toBe("invoice 1 is already settled; it was not paid again");
    expect(read.mock.calls.some(([call]) => call.fn === "is_paid")).toBe(true);
  });

  it("returns pending exit code 3 when a sent transaction has no result yet", async () => {
    const { directory } = tempKeystore();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "pendinghash",
      status: "NOT_FOUND",
    });
    vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) =>
      call.fn === "is_paid" ? xdr.ScVal.scvBool(false) : xdr.ScVal.scvVoid(),
    );

    const result = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", merchant, "--invoice", "1", "--amount", "20000000", "--json",
    ]);
    expect(result.exitCode).toBe(3);
    expect(result.payload).toEqual({ pending: true, hash: "pendinghash" });
    expect(result.human).toBe(
      "invoice 1 was sent in pendinghash but has no result yet; run the same command again",
    );
  });

  it("returns alreadySettled when a FAILED submission reads is_paid true", async () => {
    const { directory } = tempKeystore();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "failedhash",
      status: "FAILED",
      ledger: 55,
      error: "transaction failed",
    });
    const read = vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) => {
      if (call.fn === "is_paid") return xdr.ScVal.scvBool(true);
      return xdr.ScVal.scvVoid();
    });

    const result = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", merchant, "--invoice", "1", "--amount", "20000000", "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toMatchObject({
      alreadySettled: true,
      vault: CONTRACT,
      merchant,
      invoiceId: "1",
      receipt: null,
    });
    expect(read.mock.calls.some(([call]) => call.fn === "is_paid")).toBe(true);
  });

  it("returns a null receipt for a G... merchant already settled", async () => {
    const { directory } = tempKeystore();
    const merchant = Keypair.random().publicKey();
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("Error(Contract, #22)"),
    );
    const read = vi.spyOn(SorobanClient.prototype, "read").mockResolvedValue(
      xdr.ScVal.scvBool(true),
    );

    const result = await dispatch([
      "settle", "--vault", CONTRACT, "--keystore", directory,
      "--merchant", merchant, "--invoice", "4", "--amount", "20000000", "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toMatchObject({
      alreadySettled: true,
      merchant,
      invoiceId: "4",
      receipt: null,
    });
    expect(read.mock.calls.some(([call]) => call.fn === "is_paid")).toBe(true);
    expect(read.mock.calls.some(([call]) => call.fn === "get_receipt")).toBe(false);
  });
});

describe("root-signed commands", () => {
  it("unfreezes a session and advertises unfreeze in usage errors", async () => {
    const { directory, cosignerPublicKey } = tempKeystore();
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    const calls: Array<{ fn: string; args: xdr.ScVal[] }> = [];
    vi.spyOn(SorobanClient.prototype, "submit").mockImplementation(async (call) => {
      calls.push(call);
      return SUCCESS_RESULT;
    });

    const result = await dispatch([
      "session", "unfreeze", "--vault", CONTRACT, "--keystore", directory,
      "--delegate", cosignerPublicKey, "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(calls[0]?.fn).toBe("freeze_session");
    expect(scValToNative(calls[0]!.args[1]!)).toBe(false);
    expect(() => parseArgs(["session"])).toThrow(/unfreeze/);
  });

  it("sets the budget through a root authorization", async () => {
    const { directory } = tempKeystore();
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    const calls: Array<{ fn: string; args: xdr.ScVal[] }> = [];
    vi.spyOn(SorobanClient.prototype, "submit").mockImplementation(async (call) => {
      calls.push(call);
      return SUCCESS_RESULT;
    });

    const result = await dispatch([
      "set-budget", "--vault", CONTRACT, "--keystore", directory,
      "--budget", "60000000", "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toEqual(SUCCESS_RESULT);
    expect(calls[0]?.fn).toBe("set_budget");
    expect(scValToNative(calls[0]!.args[0]!)).toBe(60_000_000n);
  });
});

describe("deploy", () => {
  it("funds the cosigner on testnet and deploys with default budgets", async () => {
    const { directory, cosignerPublicKey } = tempKeystore();
    sdkMocks.fundWithFriendbot.mockResolvedValue(undefined);
    sdkMocks.deployVault.mockResolvedValue({
      vault: CONTRACT,
      token: TOKEN,
      txHash: "deployhash",
      ledger: 77,
    });

    const result = await dispatch(["deploy", "--keystore", directory, "--fund", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(result.payload).toEqual({
      vault: CONTRACT,
      token: TOKEN,
      txHash: "deployhash",
      ledger: 77,
    });
    expect(result.human).toContain(CONTRACT);
    expect(sdkMocks.fundWithFriendbot).toHaveBeenCalledWith(cosignerPublicKey);
    expect(sdkMocks.fundWithFriendbot).toHaveBeenCalledTimes(2);
    expect(sdkMocks.fundVault).toHaveBeenCalledWith(
      expect.objectContaining({ vault: CONTRACT, token: TOKEN, amount: 50_000_000n }),
    );
    expect(sdkMocks.deployVault).toHaveBeenCalledTimes(1);
    const params = sdkMocks.deployVault.mock.calls[0]![0] as {
      source: Keypair;
      level: string;
      cosignerPublicKey: string;
      budget: bigint;
      highValueThreshold: bigint;
      token?: string;
    };
    expect(params.source.publicKey()).toBe(cosignerPublicKey);
    expect(params.level).toBe("Dsa44");
    expect(params.cosignerPublicKey).toBe(cosignerPublicKey);
    expect(params.budget).toBe(50_000_000n);
    expect(params.highValueThreshold).toBe(20_000_000n);
    expect(params.token).toBeUndefined();
  });

  it("accepts budget, high-value and token overrides and rejects --fund off testnet", async () => {
    const { directory } = tempKeystore();
    sdkMocks.deployVault.mockResolvedValue({
      vault: CONTRACT,
      token: TOKEN,
      txHash: "h",
      ledger: 1,
    });

    await dispatch([
      "deploy", "--keystore", directory, "--budget", "70000000",
      "--high-value", "30000000", "--token", TOKEN, "--json",
    ]);
    const params = sdkMocks.deployVault.mock.calls[0]![0] as {
      budget: bigint;
      highValueThreshold: bigint;
      token?: string;
    };
    expect(params.budget).toBe(70_000_000n);
    expect(params.highValueThreshold).toBe(30_000_000n);
    expect(params.token).toBe(TOKEN);
    expect(sdkMocks.fundWithFriendbot).not.toHaveBeenCalled();

    await expect(
      dispatch(["deploy", "--keystore", directory, "--fund", "--network", "mainnet", "--json"]),
    ).rejects.toThrow(UsageError);
    expect(sdkMocks.fundWithFriendbot).not.toHaveBeenCalled();
  });
});
