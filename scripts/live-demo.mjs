#!/usr/bin/env node
/**
 * Deploys a fresh vault on Stellar Testnet and lets two agents pay the same
 * invoice at the same moment. No wallet, key, environment variable or Rust
 * toolchain is needed. Exits 1 unless exactly one payment lands.
 *
 * Usage: npm run demo:live
 * Optional: STELLAR_RPC_URL overrides the Testnet RPC endpoint.
 */
import { runLiveRace } from "@aegispq/sdk";

const EXPLORER = "https://stellar.expert/explorer/testnet";
const xlm = (stroops) => `${Number(stroops) / 1e7} XLM`;

console.log("AegisPQ live demo on Stellar Testnet: one invoice, two agents, one payment\n");

try {
  const result = await runLiveRace({
    rpcUrl: process.env.STELLAR_RPC_URL,
    onStep: ({ label, status, detail, txHash, ledger }) => {
      if (status !== "done") return;
      console.log(`  ok  ${label}`);
      if (detail) console.log(`      ${detail}`);
      if (txHash) console.log(`      ledger ${ledger}  ${EXPLORER}/tx/${txHash}`);
    },
  });
  const { winner, loser, recovered } = result;
  const refusal =
    loser.contractError === 22 ? "AlreadyPaid (#22)" : "refused on the ledger";
  console.log(`
Agent ${winner.worker}  PAID     ledger ${winner.ledger}  fee ${xlm(winner.feeStroops)}
         ${EXPLORER}/tx/${winner.txHash}
Agent ${loser.worker}  REFUSED  ledger ${loser.ledger}  ${refusal}
         ${EXPLORER}/tx/${loser.txHash}

Vault spent        ${xlm(result.spentStroops)}
Merchant received  ${xlm(result.merchantBalanceStroops)}
Agent ${loser.worker} recovered  ${recovered ? `the receipt for ${xlm(recovered.amountStroops)}` : "no receipt"}
Your vault         ${EXPLORER}/contract/${result.vault}

PASS one invoice, two agents, one payment (${(result.elapsedMs / 1000).toFixed(0)}s)`);
} catch (error) {
  console.error(`\nFAIL ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
