import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  approveCall,
  contractErrorCode,
  keygen,
  RELEASE_WASM,
  signRootAuthorization,
} from "../src/index.js";

const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

describe("live deployment", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("embeds release wasm that matches its recorded hash", async () => {
    for (const { hash, load } of Object.values(RELEASE_WASM)) {
      expect(createHash("sha256").update(await load()).digest("hex")).toBe(hash);
    }
  });

  it("reads the contract error number from failed transaction diagnostics", () => {
    const event = { data: "HostError: Error(Contract, #22)", amount: 1n };
    expect(contractErrorCode([event] as never)).toBe(22);
    expect(contractErrorCode([])).toBeNull();
    expect(contractErrorCode(undefined)).toBeNull();
  });

  it("signs an owner action in a browser, where Buffer does not exist", async () => {
    const root = keygen("Dsa65");
    vi.stubGlobal("Buffer", undefined);
    const entry = await signRootAuthorization({
      call: approveCall({
        vault: CONTRACT,
        merchant: CONTRACT,
        invoiceId: 1n,
        token: CONTRACT,
        amount: 1n,
        deadline: 2_000_000_000n,
        agents: [],
      }),
      level: "Dsa65",
      mlDsaSecretKey: root.secretKey,
      ed25519SecretKey: new Uint8Array(32).fill(7),
      networkPassphrase: "Test SDF Network ; September 2015",
      expirationLedger: 100,
    });
    expect(entry.credentials.type).toBe("sorobanCredentialsAddressWithDelegates");
  });
});
