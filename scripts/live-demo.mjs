#!/usr/bin/env node
/**
 * The live demo on Stellar Testnet. No wallet, key, environment variable or Rust
 * toolchain is needed. Exits 1 unless each invoice is paid exactly once.
 *
 *   Invoice 1042: agent A runs in its own process and is killed (SIGKILL) the
 *   moment its payment is sent. Agent B starts with no word from A.
 *   Invoice 1043: both agents pay in the same ledger.
 *
 * Usage: npm run demo:live
 * Optional: STELLAR_RPC_URL overrides the Testnet RPC endpoint.
 */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  agentJob,
  auditDemo,
  DEMO_AMOUNT,
  DEMO_INVOICES,
  followTransaction,
  prepareDemo,
  raceSettlement,
  runAgent,
} from "@aegispq/sdk";

const EXPLORER = "https://stellar.expert/explorer/testnet";
const xlm = (stroops) => `${Number(stroops) / 1e7} XLM`;
const say = (text, txHash) =>
  console.log(`  ${text}${txHash ? `\n    ${EXPLORER}/tx/${txHash}` : ""}`);

/** Start an agent process. With `killWhenSent` it never hears the result. */
function startAgent(job, { killWhenSent = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), ["--agent"]);
    let sent;
    child.on("message", (message) => {
      if (message.sent) {
        sent = message.sent;
        if (killWhenSent) child.kill("SIGKILL");
      } else if (message.error) reject(new Error(message.error));
      else resolve({ status: message.status, pid: child.pid });
    });
    child.on("exit", (_code, signal) => {
      if (signal === "SIGKILL" && sent) resolve({ status: "killed", txHash: sent, pid: child.pid });
      else reject(new Error("the agent process ended without a result"));
    });
    child.send(job);
  });
}

async function agentProcess() {
  const job = await new Promise((resolve) => process.once("message", resolve));
  try {
    const { status } = await runAgent(job, (sent) => process.send({ sent }));
    process.send({ status }, () => process.exit(0));
  } catch (error) {
    process.send({ error: error instanceof Error ? error.message : String(error) }, () =>
      process.exit(1),
    );
  }
}

const SETUP = {
  accounts: "Three throwaway accounts funded",
  vault: "Your vault is open",
  merchant: "The supplier's account is open",
  approve: `The owner approved invoices ${DEMO_INVOICES.crash} and ${DEMO_INVOICES.race} (ML-DSA-65 and Ed25519)`,
  sessions: "Agents A and B each got a spending limit",
  fund: "4 XLM moved into the vault",
};

async function main() {
  const started = Date.now();
  console.log("Setting up");
  const demo = await prepareDemo({
    rpcUrl: process.env.STELLAR_RPC_URL,
    onStep: ({ id, status, txHash }) => status === "done" && say(SETUP[id], txHash),
  });

  console.log(`\nInvoice ${DEMO_INVOICES.crash}: agent A dies while paying`);
  const first = await startAgent(agentJob(demo, "A", DEMO_INVOICES.crash), { killWhenSent: true });
  if (first.status !== "killed") throw new Error("agent A finished before it could be killed");
  say(`Agent A (process ${first.pid}) sent the payment and was killed before it heard back`);
  const ledger = await followTransaction(demo.config, first.txHash);
  say(`The payment landed anyway, in ledger ${ledger}. Nobody was listening`, first.txHash);
  const second = await startAgent(agentJob(demo, "B", DEMO_INVOICES.crash));
  if (second.status !== "alreadyPaid") {
    throw new Error(`agent B should have found invoice ${DEMO_INVOICES.crash} paid, got ${second.status}`);
  }
  say(`Agent B (process ${second.pid}) took over, tried to pay, and was told: already paid`);

  console.log(`\nInvoice ${DEMO_INVOICES.race}: both agents pay at once`);
  const { winner, loser } = await raceSettlement({
    config: demo.config,
    vault: demo.vault,
    merchant: demo.merchant,
    invoiceId: DEMO_INVOICES.race,
    amount: DEMO_AMOUNT,
    workers: demo.workers,
  });
  say(`Agent ${winner.worker} paid in ledger ${winner.ledger}`, winner.txHash);
  const reason = loser.contractError === 22 ? "AlreadyPaid (#22)" : "refused";
  say(`Agent ${loser.worker} was refused in ledger ${loser.ledger}: ${reason}`, loser.txHash);

  const { spent, received } = await auditDemo(demo);
  console.log(`
PASS  2 invoices, 4 attempts, 2 payments (${Math.round((Date.now() - started) / 1000)}s)
      The vault spent ${xlm(spent)} and the supplier has ${xlm(received)}.
      ${EXPLORER}/contract/${demo.vault}`);
}

if (process.argv.includes("--agent")) await agentProcess();
else {
  try {
    await main();
    process.exit(0);
  } catch (error) {
    console.error(`\nFAIL  ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
