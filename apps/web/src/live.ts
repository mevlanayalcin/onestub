/**
 * Live Testnet reads.
 *
 * `SorobanClient.read` simulates against a sequence-0 source and never looks
 * the account up, so a freshly generated `ephemeralSource()` works with no
 * funded key. The simulation is read-only and cannot change the ledger.
 */

import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { SorobanClient, ephemeralSource, networkConfig, readCall } from "@aegispq/sdk";

export const TESTNET = networkConfig("testnet");

/** Simulate a read-only contract call on testnet. No keys, no writes. */
export async function readContract(contract: string, fn: string): Promise<xdr.ScVal> {
  const client = new SorobanClient(TESTNET, ephemeralSource());
  return client.read(readCall({ vault: contract, fn }));
}

/** Read an integer contract return value as a bigint. */
export function toInteger(value: xdr.ScVal): bigint {
  const native = scValToNative(value) as unknown;
  if (typeof native === "bigint") return native;
  if (typeof native === "number") return BigInt(native);
  if (typeof native === "string" && /^-?\d+$/.test(native)) return BigInt(native);
  throw new Error(`expected an integer return value, got ${typeof native}`);
}
