import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Address, Keypair, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { encodeMuxedContract, invoiceDestination, SorobanClient } from "@onestub/sdk";
import { handleRequest, parseLine } from "../src/server.js";
import type { ToolContext } from "../src/tools.js";

const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const MERCHANT = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const TOKEN = "CDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";
const WORKER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

afterEach(() => {
  vi.restoreAllMocks();
});

function statePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "onestub-mcp-"));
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
    }),
  );
  return path;
}

function context(): ToolContext {
  return { network: "testnet", state: statePath() };
}

function contextWithWorkerKeystore(): ToolContext {
  const dir = mkdtempSync(join(tmpdir(), "onestub-mcp-ks-"));
  const kp = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
  writeFileSync(
    join(dir, "worker.json"),
    JSON.stringify({ publicKey: kp.publicKey(), secretKey: Buffer.from(kp.rawSecretKey()).toString("hex") }),
  );
  return {
    network: "testnet",
    rpcUrl: "http://127.0.0.1:1",
    keystore: dir,
    state: statePath(),
  };
}

describe("MCP protocol", () => {
  it("answers initialize with the tools capability", async () => {
    const response = await handleRequest(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      context(),
    );
    expect(response?.result).toMatchObject({
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "onestub-mcp" },
    });
  });

  it("lists four tools with input schemas", async () => {
    const response = await handleRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      context(),
    );
    const tools = (response?.result as { tools: Array<{ name: string; inputSchema: unknown }> }).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "get_budget",
      "dry_run_policy",
      "submit_payment",
      "get_receipt",
    ]);
    for (const tool of tools) expect(tool.inputSchema).toBeTruthy();
  });

  it("does not answer a notification", async () => {
    const response = await handleRequest(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      context(),
    );
    expect(response).toBeNull();
  });

  it("rejects an unknown method with -32601", async () => {
    const response = await handleRequest(
      { jsonrpc: "2.0", id: 3, method: "resources/list" },
      context(),
    );
    expect(response?.error?.code).toBe(-32601);
  });

  it("rejects a malformed line", () => {
    expect(() => parseLine("{}")).toThrow(/JSON-RPC/);
    expect(parseLine("   ")).toBeNull();
  });
});

describe("MCP tools", () => {
  it("reads the budget from the state file", async () => {
    const response = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_budget", arguments: { vault: CONTRACT } },
      },
      context(),
    );
    const content = (response?.result as { content: Array<{ text: string }> }).content[0]!;
    expect(JSON.parse(content.text)).toMatchObject({
      budget: "100000000",
      spent: "20000000",
      remaining: "80000000",
      source: "state-file",
    });
  });

  it("denies a duplicate through dry_run_policy", async () => {
    const response = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "dry_run_policy",
          arguments: {
            worker: WORKER,
            merchant: MERCHANT,
            invoiceId: "1",
            amount: "20000000",
          },
        },
      },
      context(),
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      allowed: false,
      code: "AlreadyPaid",
      numeric: 22,
    });
  });

  it("allows a fresh invoice through dry_run_policy", async () => {
    const response = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "dry_run_policy",
          arguments: {
            worker: WORKER,
            merchant: MERCHANT,
            invoiceId: "2",
            amount: "20000000",
          },
        },
      },
      context(),
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toEqual({ allowed: true });
  });

  it("refuses submit_payment without a worker keystore", async () => {
    const response = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "submit_payment",
          arguments: {
            vault: CONTRACT,
            merchant: MERCHANT,
            invoiceId: "2",
            amount: "20000000",
          },
        },
      },
      { network: "testnet", state: statePath() },
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/keystore/);
  });

  it("rejects mismatched W... and M... ids in submit_payment", async () => {
    const ctx = contextWithWorkerKeystore();
    const validMerchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const wrongId = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 72,
        method: "tools/call",
        params: {
          name: "submit_payment",
          arguments: {
            vault: CONTRACT,
            merchant: encodeMuxedContract(validMerchant, 99n),
            invoiceId: "2",
            amount: "20000000",
          },
        },
      },
      ctx,
    );
    const wrongIdRes = wrongId?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(wrongIdRes.isError).toBe(true);
    expect(JSON.parse(wrongIdRes.content[0]!.text)).toMatchObject({
      submitted: false,
      code: "MuxedIdMismatch",
      numeric: 28,
    });

    const account = Keypair.random().publicKey();
    const wrongMuxedAccount = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 721,
        method: "tools/call",
        params: {
          name: "submit_payment",
          arguments: {
            vault: CONTRACT,
            merchant: invoiceDestination(account, 99n),
            invoiceId: "2",
            amount: "20000000",
          },
        },
      },
      ctx,
    );
    const wrongMuxedRes = wrongMuxedAccount?.result as {
      content: Array<{ text: string }>;
      isError: boolean;
    };
    expect(wrongMuxedRes.isError).toBe(true);
    expect(JSON.parse(wrongMuxedRes.content[0]!.text)).toMatchObject({
      submitted: false,
      code: "MuxedIdMismatch",
      numeric: 28,
    });
  });

  it("evaluates policy against decoded base C... when submit_payment receives valid W...", async () => {
    const dir = mkdtempSync(join(tmpdir(), "onestub-mcp-ks2-"));
    const kp = Keypair.random();
    const validMerchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    writeFileSync(
      join(dir, "worker.json"),
      JSON.stringify({ publicKey: kp.publicKey(), secretKey: Buffer.from(kp.rawSecretKey()).toString("hex") }),
    );
    const state = JSON.parse(
      (await import("node:fs")).readFileSync(statePath(), "utf8"),
    ) as Record<string, unknown>;
    (state.invoices as Array<Record<string, unknown>>)[1]!.merchant = validMerchant;
    (state.invoices as Array<Record<string, unknown>>)[1]!.agents = [kp.publicKey()];
    (state.sessions as Array<Record<string, unknown>>)[0]!.delegate = kp.publicKey();
    (state.sessions as Array<Record<string, unknown>>)[0]!.allowedDestinations = [validMerchant];
    const customState = join(dir, "state.json");
    writeFileSync(customState, JSON.stringify(state));

    const response = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 73,
        method: "tools/call",
        params: {
          name: "submit_payment",
          arguments: {
            vault: CONTRACT,
            merchant: encodeMuxedContract(validMerchant, 2n),
            invoiceId: "2",
            amount: "20000000",
          },
        },
      },
      { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore: dir, state: customState },
    );
    const res = response?.result as { content: Array<{ text: string }>; isError: boolean };
    // Reaches RPC transport (unreachable 127.0.0.1:1) rather than failing policy with InvoiceNotFound.
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).not.toMatch(/InvoiceNotFound|DestinationNotAllowed|MuxedIdMismatch/);
  });

  it("recovers a receipt by invoice id", async () => {
    const response = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: {
          name: "get_receipt",
          arguments: { merchant: MERCHANT, vault: CONTRACT, invoiceId: "1" },
        },
      },
      context(),
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      receipt: { amount: "20000000" },
    });
  });

  it("rejects get_receipt when merchant does not match offline state", async () => {
    const otherMerchant = StrKey.encodeContract(Buffer.alloc(32, 9));
    const response = await handleRequest(
      {
        jsonrpc: "2.0",
        id: 81,
        method: "tools/call",
        params: {
          name: "get_receipt",
          arguments: { merchant: otherMerchant, vault: CONTRACT, invoiceId: "1" },
        },
      },
      context(),
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toEqual({ receipt: null });
  });
});

describe("stdio framing", () => {
  it("serves initialize and tools/list over stdin", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: join(import.meta.dirname, ".."),
      env: { ...process.env, ONESTUB_STATE: statePath() },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const lines: string[] = [];
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      lines.push(...chunk.split("\n").filter((line) => line.length > 0));
    });

    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`,
    );

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("MCP server did not answer")), 15000);
      const check = setInterval(() => {
        if (lines.length >= 2) {
          clearInterval(check);
          clearTimeout(timer);
          resolve();
        }
      }, 50);
    });
    child.kill();

    const first = JSON.parse(lines[0]!) as { result: { serverInfo: { name: string } } };
    const second = JSON.parse(lines[1]!) as { result: { tools: unknown[] } };
    expect(first.result.serverInfo.name).toBe("onestub-mcp");
    expect(second.result.tools).toHaveLength(4);
  });
});

function receiptScVal(
  token: string,
  amount = 20_000_000n,
  firstSeenAt = 1_700_000_000n,
  invoiceId = 2n,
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

function settlementScVal(merchant: string, token: string, invoiceId = 2n) {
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

function workerKeystore(worker: Keypair): string {
  const dir = mkdtempSync(join(tmpdir(), "onestub-mcp-ks-"));
  writeFileSync(
    join(dir, "worker.json"),
    JSON.stringify({
      publicKey: worker.publicKey(),
      secretKey: Buffer.from(worker.rawSecretKey()).toString("hex"),
    }),
  );
  return dir;
}

function customState(opts: {
  worker: string;
  merchant: string;
  invoiceId?: string;
  status?: "Approved" | "Paid";
  receipts?: unknown[];
}): string {
  const invoiceId = opts.invoiceId ?? "2";
  const directory = mkdtempSync(join(tmpdir(), "onestub-mcp-"));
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
          merchant: opts.merchant,
          invoiceId,
          token: TOKEN,
          amount: "20000000",
          deadline: "1700086400",
          agents: [opts.worker],
          status: opts.status ?? "Approved",
          paidAt: opts.status === "Paid" ? "1700000000" : "0",
        },
      ],
      sessions: [
        {
          delegate: opts.worker,
          perTxCap: "20000000",
          epochLimit: "100000000",
          windowStart: "1700000000",
          windowSpent: "20000000",
          allowedTokens: [TOKEN],
          allowedDestinations: [opts.merchant],
          expiryLedger: 10000,
          frozen: false,
          revoked: false,
        },
      ],
      receipts: opts.receipts ?? [],
    }),
  );
  return path;
}

function callSubmitPayment(
  ctx: ToolContext,
  args: { vault: string; merchant: string; invoiceId: string; amount: string },
) {
  return handleRequest(
    {
      jsonrpc: "2.0",
      id: 90,
      method: "tools/call",
      params: { name: "submit_payment", arguments: args },
    },
    ctx,
  );
}

describe("submit_payment retry safety", () => {
  it("describes C..., G..., W... and M... destinations in the schema", async () => {
    const response = await handleRequest(
      { jsonrpc: "2.0", id: 91, method: "tools/list" },
      context(),
    );
    const tools = (response?.result as {
      tools: Array<{ name: string; inputSchema: { properties: Record<string, { description?: string }> } }>;
    }).tools;
    const submit = tools.find((tool) => tool.name === "submit_payment")!;
    expect(submit.inputSchema.properties.merchant!.description).toMatch(
      /C\.\.\..*G\.\.\..*W\.\.\..*M\.\.\./,
    );
  });

  it("accepts C..., G..., W... and M... and resolves the destination passed to the vault", async () => {
    const contractMerchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const accountMerchant = Keypair.random().publicKey();
    const cases = [
      {
        base: contractMerchant,
        input: contractMerchant,
        destination: invoiceDestination(contractMerchant, 2n),
      },
      {
        base: accountMerchant,
        input: accountMerchant,
        destination: invoiceDestination(accountMerchant, 2n),
      },
      {
        base: contractMerchant,
        input: invoiceDestination(contractMerchant, 2n),
        destination: invoiceDestination(contractMerchant, 2n),
      },
      {
        base: accountMerchant,
        input: invoiceDestination(accountMerchant, 2n),
        destination: invoiceDestination(accountMerchant, 2n),
      },
    ];

    for (const entry of cases) {
      const worker = Keypair.random();
      const keystore = workerKeystore(worker);
      const state = customState({ worker: worker.publicKey(), merchant: entry.base });
      vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
      vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) =>
        call.fn === "is_paid" ? xdr.ScVal.scvBool(true) : xdr.ScVal.scvVoid(),
      );
      const calls: Array<{ args: xdr.ScVal[] }> = [];
      vi.spyOn(SorobanClient.prototype, "submit").mockImplementation(async (call) => {
        calls.push(call);
        throw new Error("simulation failed: HostError: Error(Contract, #22)");
      });

      const response = await callSubmitPayment(
        { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore, state },
        { vault: CONTRACT, merchant: entry.input, invoiceId: "2", amount: "20000000" },
      );
      const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
      expect(result.isError).toBe(false);
      expect(JSON.parse(result.content[0]!.text)).toEqual({
        submitted: false,
        alreadySettled: true,
        receipt: null,
      });
      expect(calls[0]!.args[1]).toBeDefined();
      expect(
        (await import("@stellar/stellar-sdk")).scValToNative(calls[0]!.args[1]!),
      ).toBe(entry.destination);
      vi.restoreAllMocks();
    }
  });

  it("returns alreadySettled when the local policy mirror says AlreadyPaid", async () => {
    const worker = Keypair.random();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const record = {
      payerVault: CONTRACT,
      invoiceId: "2",
      token: TOKEN,
      amount: "20000000",
      firstSeenAt: "1700000000",
    };
    const state = customState({
      worker: worker.publicKey(),
      merchant,
      status: "Paid",
      receipts: [record],
    });
    const keystore = workerKeystore(worker);
    const submit = vi.spyOn(SorobanClient.prototype, "submit");

    const response = await callSubmitPayment(
      { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore, state },
      { vault: CONTRACT, merchant, invoiceId: "2", amount: "20000000" },
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      submitted: false,
      alreadySettled: true,
      receipt: record,
    });
    expect(submit).not.toHaveBeenCalled();
  });

  it("reads the receipt from the state file when a state-mode submission hits #22", async () => {
    const worker = Keypair.random();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const record = {
      payerVault: CONTRACT,
      invoiceId: "2",
      token: TOKEN,
      amount: "20000000",
      firstSeenAt: "1700000000",
    };
    const state = customState({
      worker: worker.publicKey(),
      merchant,
      receipts: [record],
    });
    const keystore = workerKeystore(worker);
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("simulation failed: HostError: Error(Contract, #22)"),
    );
    const read = vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) =>
      call.fn === "is_paid" ? xdr.ScVal.scvBool(true) : xdr.ScVal.scvVoid(),
    );

    const response = await callSubmitPayment(
      { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore, state },
      { vault: CONTRACT, merchant, invoiceId: "2", amount: "20000000" },
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      submitted: false,
      alreadySettled: true,
      receipt: record,
    });
    expect(read.mock.calls.some(([call]) => call.fn === "is_paid")).toBe(true);
  });

  it("returns alreadySettled with an RPC receipt when a FAILED submission reads is_paid true", async () => {
    const worker = Keypair.random();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const keystore = workerKeystore(worker);
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "failedhash",
      status: "FAILED",
      ledger: 55,
      error: "transaction failed",
    });
    const receiptToken = StrKey.encodeContract(Buffer.alloc(32, 3));
    const read = vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) => {
      if (call.fn === "is_paid") return xdr.ScVal.scvBool(true);
      return receiptScVal(receiptToken);
    });

    const response = await callSubmitPayment(
      { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore },
      { vault: CONTRACT, merchant, invoiceId: "2", amount: "20000000" },
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      submitted: false,
      alreadySettled: true,
      receipt: {
        invoiceId: "2",
        token: receiptToken,
        amount: "20000000",
        firstSeenAt: "1700000000",
      },
    });
    expect(read.mock.calls.some(([call]) => call.fn === "is_paid")).toBe(true);
    expect(read.mock.calls.some(([call]) => call.fn === "get_receipt")).toBe(true);
  });

  it("returns alreadySettled with a null receipt for a G... merchant on #22", async () => {
    const worker = Keypair.random();
    const merchant = Keypair.random().publicKey();
    const keystore = workerKeystore(worker);
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("simulation failed: HostError: Error(Contract, #22)"),
    );
    const read = vi.spyOn(SorobanClient.prototype, "read").mockResolvedValue(
      xdr.ScVal.scvBool(true),
    );

    const response = await callSubmitPayment(
      { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore },
      { vault: CONTRACT, merchant, invoiceId: "2", amount: "20000000" },
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      submitted: false,
      alreadySettled: true,
      receipt: null,
    });
    expect(read.mock.calls.some(([call]) => call.fn === "is_paid")).toBe(true);
    expect(read.mock.calls.some(([call]) => call.fn === "get_receipt")).toBe(false);
  });

  it("returns alreadySettled when an expired session (#16) is rejected but is_paid is true", async () => {
    const worker = Keypair.random();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const receiptToken = StrKey.encodeContract(Buffer.alloc(32, 3));
    const keystore = workerKeystore(worker);
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("simulation failed: HostError: Error(Contract, #16)"),
    );
    const read = vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) =>
      call.fn === "is_paid" ? xdr.ScVal.scvBool(true) : receiptScVal(receiptToken),
    );

    const response = await callSubmitPayment(
      { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore },
      { vault: CONTRACT, merchant, invoiceId: "2", amount: "20000000" },
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      submitted: false,
      alreadySettled: true,
      receipt: {
        invoiceId: "2",
        token: receiptToken,
        amount: "20000000",
        firstSeenAt: "1700000000",
      },
    });
    expect(read.mock.calls.some(([call]) => call.fn === "is_paid")).toBe(true);
  });

  it("returns pending with isError true when a sent transaction has no result yet", async () => {
    const worker = Keypair.random();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const keystore = workerKeystore(worker);
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "pendinghash",
      status: "NOT_FOUND",
    });
    vi.spyOn(SorobanClient.prototype, "read").mockImplementation(async (call) =>
      call.fn === "is_paid" ? xdr.ScVal.scvBool(false) : xdr.ScVal.scvVoid(),
    );

    const response = await callSubmitPayment(
      { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore },
      { vault: CONTRACT, merchant, invoiceId: "2", amount: "20000000" },
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      submitted: false,
      pending: true,
      hash: "pendinghash",
      reason: "sent but not final yet; call submit_payment again, it will not pay twice",
    });
  });

  it("returns submitted true with the settlement receipt on success", async () => {
    const worker = Keypair.random();
    const merchant = StrKey.encodeContract(Buffer.alloc(32, 2));
    const token = StrKey.encodeContract(Buffer.alloc(32, 3));
    const keystore = workerKeystore(worker);
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "settledhash",
      status: "SUCCESS",
      ledger: 123,
      feeCharged: "100",
      returnValue: settlementScVal(merchant, token),
    });

    const response = await callSubmitPayment(
      { network: "testnet", rpcUrl: "http://127.0.0.1:1", keystore },
      { vault: CONTRACT, merchant, invoiceId: "2", amount: "20000000" },
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      submitted: true,
      hash: "settledhash",
      receipt: {
        schema: "onestub.settlement.v1",
        network: "testnet",
        vault: CONTRACT,
        merchant,
        invoiceId: "2",
        destination: invoiceDestination(merchant, 2n),
        token,
        amount: "20000000",
        paidAt: "1700000000",
        budget: "100000000",
        spentAfter: "20000000",
        remaining: "80000000",
        ledger: 123,
        txHash: "settledhash",
        worker: worker.publicKey(),
        feeStroops: "100",
      },
    });
  });
});
