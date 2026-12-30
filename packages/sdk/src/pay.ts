/**
 * Paying an invoice from an agent that may have been here before.
 *
 * The caller never has to know whether an earlier attempt went through. Every
 * failure is checked against the vault's own `is_paid` record, which any agent
 * can read, so a retry ends in "already paid" and not in an error, even when the
 * agent's session has expired in the meantime.
 */

import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { decodeReceipt, decodeSettlement, type MerchantReceipt, type SettlementResult } from "./decode.js";
import { decodeInvoiceDestination, invoiceDestination } from "./muxed.js";
import type { SorobanClient, SubmissionResult } from "./rpc.js";
import { isPaidCall, merchantReceiptCall, settleCall, signAccountAuthorization } from "./tx.js";

export interface InvoicePayment {
  vault: string;
  /** `C...`, `G...`, or a `W...`/`M...` address that carries this invoice id. */
  merchant: string;
  invoiceId: bigint;
  amount: bigint;
}

export type PaymentOutcome =
  | { status: "paid"; settlement: SettlementResult; submission: SubmissionResult }
  | { status: "alreadyPaid"; receipt: MerchantReceipt | null }
  | { status: "failed"; submission: SubmissionResult }
  /** Sent, but not final yet. Calling again is safe. */
  | { status: "unknown"; submission: SubmissionResult };

/** Whether the vault has recorded this invoice as paid. Needs no session. */
export async function isInvoicePaid(
  client: SorobanClient,
  invoice: Pick<InvoicePayment, "vault" | "merchant" | "invoiceId">,
): Promise<boolean> {
  const { address } = decodeInvoiceDestination(
    invoiceDestination(invoice.merchant, invoice.invoiceId),
  );
  return scValToNative(await client.read(isPaidCall({ ...invoice, merchant: address }))) === true;
}

/** The merchant's own receipt, or null when it has none for this invoice. */
export async function readReceipt(
  client: SorobanClient,
  invoice: Pick<InvoicePayment, "vault" | "merchant" | "invoiceId">,
): Promise<MerchantReceipt | null> {
  const { address } = decodeInvoiceDestination(
    invoiceDestination(invoice.merchant, invoice.invoiceId),
  );
  if (!address.startsWith("C")) return null;
  const value = await client.read(merchantReceiptCall({ ...invoice, merchant: address }));
  return scValToNative(value) ? decodeReceipt(value) : null;
}

/** Pay one approved invoice, or learn that it is already paid. */
export async function payInvoice(
  client: SorobanClient,
  worker: Keypair,
  invoice: InvoicePayment,
  onSent?: (txHash: string) => void,
): Promise<PaymentOutcome> {
  const { vault, invoiceId, amount } = invoice;
  const call = settleCall({
    vault,
    worker: worker.publicKey(),
    merchant: invoiceDestination(invoice.merchant, invoiceId),
    invoiceId,
    amount,
  });
  const alreadyPaid = async (): Promise<PaymentOutcome | null> =>
    (await isInvoicePaid(client, invoice).catch(() => false))
      ? { status: "alreadyPaid", receipt: await readReceipt(client, invoice).catch(() => null) }
      : null;

  let submission: SubmissionResult;
  try {
    const auth = await signAccountAuthorization({
      call,
      keypair: worker,
      networkPassphrase: client.config.passphrase,
      expirationLedger: (await client.latestLedger()) + 100,
    });
    submission = await client.submit(call, [auth], onSent);
  } catch (error) {
    const outcome = await alreadyPaid();
    if (outcome) return outcome;
    throw error;
  }
  if (submission.status === "SUCCESS" && submission.returnValue) {
    return { status: "paid", settlement: decodeSettlement(submission.returnValue), submission };
  }
  return (
    (await alreadyPaid()) ?? {
      status: submission.status === "FAILED" ? "failed" : "unknown",
      submission,
    }
  );
}
