/**
 * CAP-84 muxed contract addresses (`W...`).
 *
 * The multiplexed id is *part of the address*, not metadata: a transfer to
 * `<vault, 0>` and `<vault, None>` are different on-chain destinations. The
 * vault keys accounting by `(address, id)` and refuses `None`; this module keeps
 * the same distinction in TypeScript.
 */

import {
  Address,
  StrKey,
  encodeMuxedAccountToAddress,
  encodeMuxedAccount,
  encodeMuxedContractAddress,
} from "@stellar/stellar-sdk";

export interface DecodedMuxedContract {
  /** Base contract address (`C...`). */
  contract: string;
  /** Multiplexed id, always present for a valid `W...` address. */
  id: bigint;
}

/** Encode a `W...` address for a contract and a 64 bit id. */
export function encodeMuxedContract(contract: string, id: bigint | number | string): string {
  const value = typeof id === "bigint" ? id : BigInt(id);
  if (value < 0n || value > 2n ** 64n - 1n) {
    throw new Error("multiplexed id must fit in an unsigned 64 bit integer");
  }
  return encodeMuxedContractAddress(contract, value.toString());
}

/** Decode a `W...` address into its base contract and id. */
export function decodeMuxedContract(address: string): DecodedMuxedContract {
  if (!StrKey.isValidMuxedContract(address)) {
    throw new Error("not a muxed contract address (W...)");
  }
  const raw = StrKey.decodeMuxedContract(address);
  const contract = StrKey.encodeContract(raw.slice(0, 32));
  // No `Buffer` here: this module is imported by the static web app.
  let id = 0n;
  for (const byte of raw.slice(32, 40)) id = (id << 8n) | BigInt(byte);
  return { contract, id };
}

/**
 * The muxed destination `settle_invoice` expects for one invoice: a merchant
 * contract (`C...`) becomes `W...`, a plain account (`G...`) becomes `M...`. An
 * address that already carries an id must carry this invoice's id.
 */
export function invoiceDestination(merchant: string, invoiceId: bigint): string {
  if (StrKey.isValidContract(merchant)) return encodeMuxedContract(merchant, invoiceId);
  if (StrKey.isValidEd25519PublicKey(merchant)) {
    return encodeMuxedAccountToAddress(encodeMuxedAccount(merchant, invoiceId.toString()));
  }
  const { id } = decodeInvoiceDestination(merchant);
  if (id !== invoiceId) {
    throw new Error(`muxed destination encodes invoice ${id}, request used ${invoiceId}`);
  }
  return merchant;
}

/** Split a `W...` or `M...` destination into its base address and invoice id. */
export function decodeInvoiceDestination(destination: string): { address: string; id: bigint } {
  if (StrKey.isValidMed25519PublicKey(destination)) {
    const raw = StrKey.decodeMed25519PublicKey(destination);
    let id = 0n;
    for (const byte of raw.slice(32, 40)) id = (id << 8n) | BigInt(byte);
    return { address: StrKey.encodeEd25519PublicKey(raw.slice(0, 32)), id };
  }
  const { contract, id } = decodeMuxedContract(destination);
  return { address: contract, id };
}

/**
 * A Soroban `Address` value for the muxed destination. This is what a contract
 * argument of type `MuxedAddress` accepts.
 */
export function muxedToAddress(address: string): Address {
  return new Address(address);
}

/**
 * Compare two muxed destinations the way the vault does: by `(address, id)`.
 * `None` never equals `Some(0)`.
 */
export function sameMuxed(
  a: { address: string; id: bigint | null },
  b: { address: string; id: bigint | null },
): boolean {
  return a.address === b.address && a.id === b.id;
}

/** The vault's `(address, id)` storage key, rendered for logs and receipts. */
export function muxedAccountKey(contract: string, id: bigint): string {
  return `${contract}:${id.toString()}`;
}
