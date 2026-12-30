import { afterEach, describe, expect, it, vi } from "vitest";
import { Address, Keypair, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  invoiceDestination,
  networkConfig,
  payInvoice,
  SorobanClient,
} from "../src/index.js";

const VAULT = StrKey.encodeContract(new Uint8Array(32).fill(1));
const MERCHANT = StrKey.encodeContract(new Uint8Array(32).fill(2));
const TOKEN = StrKey.encodeContract(new Uint8Array(32).fill(3));
const WORKER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 4));
const INVOICE_ID = 7n;
const AMOUNT = 20_000_000n;

function client(): SorobanClient {
  return new SorobanClient(networkConfig("testnet"), WORKER);
}

function receiptScVal() {
  const sym = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return xdr.ScVal.scvMap([
    sym("amount", nativeToScVal(AMOUNT, { type: "i128" })),
    sym("first_seen_at", nativeToScVal(1_700_000_000n, { type: "u64" })),
    sym("invoice_id", nativeToScVal(INVOICE_ID, { type: "u64" })),
    sym("token", Address.fromString(TOKEN).toScVal()),
  ]);
}

function settlementScVal() {
  const sym = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return xdr.ScVal.scvMap([
    sym("merchant", Address.fromString(MERCHANT).toScVal()),
    sym("invoice_id", nativeToScVal(INVOICE_ID, { type: "u64" })),
    sym("token", Address.fromString(TOKEN).toScVal()),
    sym("amount", nativeToScVal(AMOUNT, { type: "i128" })),
    sym("paid_at", nativeToScVal(1_700_000_000n, { type: "u64" })),
    sym("spent_after", nativeToScVal(AMOUNT, { type: "i128" })),
    sym("budget", nativeToScVal(100_000_000n, { type: "i128" })),
    sym("destination", nativeToScVal(invoiceDestination(MERCHANT, INVOICE_ID), { type: "string" })),
    sym("receipt_recorded", xdr.ScVal.scvBool(true)),
  ]);
}

function readIsPaid(value: boolean, receipt = receiptScVal()) {
  return vi
    .spyOn(SorobanClient.prototype, "read")
    .mockImplementation(async (call) =>
      call.fn === "is_paid" ? xdr.ScVal.scvBool(value) : receipt,
    );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("payInvoice", () => {
  it("reports paid with the decoded settlement and submission", async () => {
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    const submit = vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "txhash",
      status: "SUCCESS",
      ledger: 123,
      feeCharged: "100",
      returnValue: settlementScVal(),
    });

    const outcome = await payInvoice(client(), WORKER, {
      vault: VAULT,
      merchant: MERCHANT,
      invoiceId: INVOICE_ID,
      amount: AMOUNT,
    });
    expect(outcome).toMatchObject({
      status: "paid",
      submission: { hash: "txhash", status: "SUCCESS", ledger: 123 },
      settlement: {
        merchant: MERCHANT,
        invoiceId: INVOICE_ID,
        token: TOKEN,
        amount: AMOUNT,
        paidAt: 1_700_000_000n,
        spentAfter: AMOUNT,
        budget: 100_000_000n,
        destination: invoiceDestination(MERCHANT, INVOICE_ID),
        receiptRecorded: true,
      },
    });
    expect(submit.mock.calls[0]?.[0].fn).toBe("settle_invoice");
    expect(submit.mock.calls[0]?.[1]).toHaveLength(1);
  });

  it("reports alreadyPaid when the contract rejects with #22 and is_paid is true", async () => {
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("HostError: Error(Contract, #22)"),
    );
    const read = readIsPaid(true);

    const outcome = await payInvoice(client(), WORKER, {
      vault: VAULT,
      merchant: MERCHANT,
      invoiceId: INVOICE_ID,
      amount: AMOUNT,
    });
    expect(outcome).toEqual({
      status: "alreadyPaid",
      receipt: {
        invoiceId: INVOICE_ID,
        token: TOKEN,
        amount: AMOUNT,
        firstSeenAt: 1_700_000_000n,
      },
    });
    expect(read.mock.calls.map(([call]) => call.fn)).toEqual(["is_paid", "get_receipt"]);
  });

  it("reports alreadyPaid when an expired session (#16) is rejected and is_paid is true", async () => {
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("HostError: Error(Contract, #16)"),
    );
    readIsPaid(true);

    const outcome = await payInvoice(client(), WORKER, {
      vault: VAULT,
      merchant: MERCHANT,
      invoiceId: INVOICE_ID,
      amount: AMOUNT,
    });
    expect(outcome).toMatchObject({
      status: "alreadyPaid",
      receipt: { invoiceId: INVOICE_ID, amount: AMOUNT },
    });
  });

  it("rethrows the submission error when is_paid is false", async () => {
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("HostError: Error(Contract, #16)"),
    );
    const read = readIsPaid(false);

    await expect(
      payInvoice(client(), WORKER, {
        vault: VAULT,
        merchant: MERCHANT,
        invoiceId: INVOICE_ID,
        amount: AMOUNT,
      }),
    ).rejects.toThrow("Error(Contract, #16)");
    expect(read.mock.calls.map(([call]) => call.fn)).toEqual(["is_paid"]);
  });

  it("reports failed when a FAILED submission is not paid", async () => {
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "failedhash",
      status: "FAILED",
      ledger: 55,
      error: "transaction failed",
    });
    const read = readIsPaid(false);

    const outcome = await payInvoice(client(), WORKER, {
      vault: VAULT,
      merchant: MERCHANT,
      invoiceId: INVOICE_ID,
      amount: AMOUNT,
    });
    expect(outcome).toEqual({
      status: "failed",
      submission: {
        hash: "failedhash",
        status: "FAILED",
        ledger: 55,
        error: "transaction failed",
      },
    });
    expect(read.mock.calls.map(([call]) => call.fn)).toEqual(["is_paid"]);
  });

  it("reports unknown when the status is NOT_FOUND and is_paid is false", async () => {
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockResolvedValue({
      hash: "pendinghash",
      status: "NOT_FOUND",
    });
    const read = readIsPaid(false);

    const outcome = await payInvoice(client(), WORKER, {
      vault: VAULT,
      merchant: MERCHANT,
      invoiceId: INVOICE_ID,
      amount: AMOUNT,
    });
    expect(outcome).toEqual({
      status: "unknown",
      submission: { hash: "pendinghash", status: "NOT_FOUND" },
    });
    expect(read.mock.calls.map(([call]) => call.fn)).toEqual(["is_paid"]);
  });

  it("returns a null receipt for a G... merchant without reading a receipt", async () => {
    const account = Keypair.random().publicKey();
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    vi.spyOn(SorobanClient.prototype, "submit").mockRejectedValue(
      new Error("HostError: Error(Contract, #22)"),
    );
    const read = readIsPaid(true);

    const outcome = await payInvoice(client(), WORKER, {
      vault: VAULT,
      merchant: account,
      invoiceId: INVOICE_ID,
      amount: AMOUNT,
    });
    expect(outcome).toEqual({ status: "alreadyPaid", receipt: null });
    expect(read.mock.calls.map(([call]) => call.fn)).toEqual(["is_paid"]);
  });

  it("passes onSent through to submit", async () => {
    vi.spyOn(SorobanClient.prototype, "latestLedger").mockResolvedValue(100);
    const submit = vi.spyOn(SorobanClient.prototype, "submit").mockImplementation(
      async (_call, _auth, onSent) => {
        onSent?.("senthash");
        return {
          hash: "senthash",
          status: "SUCCESS",
          ledger: 9,
          feeCharged: "1",
          returnValue: settlementScVal(),
        };
      },
    );
    const onSent = vi.fn();

    const outcome = await payInvoice(
      client(),
      WORKER,
      { vault: VAULT, merchant: MERCHANT, invoiceId: INVOICE_ID, amount: AMOUNT },
      onSent,
    );
    expect(outcome.status).toBe("paid");
    expect(submit.mock.calls[0]?.[2]).toBe(onSent);
    expect(onSent).toHaveBeenCalledWith("senthash");
  });
});
