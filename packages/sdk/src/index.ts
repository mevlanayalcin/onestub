/**
 * @aegispq/sdk
 *
 * Public surface:
 *  - ML-DSA keygen / sign / verify with FIPS 204 contexts
 *  - domain separation and root authorization entries matching the vault
 *  - CAP-84 muxed contract addresses
 *  - policy dry runs and machine readable receipts
 *  - Soroban RPC reads and submissions
 *  - paying an invoice safely after a crash
 *  - Testnet deployment and the live demo
 *  - the offline state document shared by the CLI, the MCP server and the web app
 */

export * from "./constants.js";
export * from "./crypto.js";
export * from "./domain.js";
export * from "./scval.js";
export * from "./muxed.js";
export * from "./policy.js";
export * from "./decode.js";
export * from "./receipt.js";
export * from "./tx.js";
export * from "./fleet.js";
export * from "./rpc.js";
export * from "./pay.js";
export * from "./release.js";
export * from "./live.js";
export * from "./state.js";
