import {
  agentJob,
  auditDemo,
  DEMO_AMOUNT,
  DEMO_INVOICES,
  followTransaction,
  prepareDemo,
  raceSettlement,
  type AgentJob,
} from "@onestub/sdk";
import type { StoryEvent } from "./story";

interface AgentMessage {
  sent?: string;
  status?: string;
  paidAt?: string;
  error?: string;
}

/** Start an agent and resolve with the first message `until` accepts, then stop it. */
function agent(job: AgentJob, until: (message: AgentMessage) => boolean): Promise<AgentMessage> {
  const worker = new Worker(new URL("./agent.worker.ts", import.meta.url), { type: "module" });
  return new Promise<AgentMessage>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<AgentMessage>) => {
      if (data.error) reject(new Error(data.error));
      else if (until(data)) resolve(data);
    };
    worker.onerror = (event) => reject(new Error(event.message || "the agent could not start"));
    worker.postMessage(job);
  }).finally(() => worker.terminate());
}

export async function runStory(tell: (event: StoryEvent) => void): Promise<void> {
  tell({ type: "start" });
  try {
    const demo = await prepareDemo({ onStep: (step) => tell({ type: "setup", step }) });
    tell({ type: "vault", vault: demo.vault });

    const { sent } = await agent(agentJob(demo, "A", DEMO_INVOICES.crash), (m) => !!m.sent);
    if (!sent) throw new Error("agent A never sent its payment");
    tell({ type: "crash", change: { sentTx: sent, killed: true } });
    const landedIn = await followTransaction(demo.config, sent);
    tell({ type: "crash", change: { landedIn } });

    tell({ type: "crash", change: { takenOver: true } });
    const second = await agent(agentJob(demo, "B", DEMO_INVOICES.crash), (m) => !!m.status);
    if (second.status !== "alreadyPaid") {
      throw new Error(`agent B expected a paid invoice and got "${second.status}"`);
    }
    tell({
      type: "crash",
      change: { receipt: second.paidAt ? { paidAt: second.paidAt } : "none" },
    });

    tell({ type: "race", change: { started: true } });
    const outcome = await raceSettlement({
      config: demo.config,
      vault: demo.vault,
      merchant: demo.merchant,
      invoiceId: DEMO_INVOICES.race,
      amount: DEMO_AMOUNT,
      workers: demo.workers,
    });
    tell({ type: "race", change: { outcome } });

    const { spent, received } = await auditDemo(demo);
    tell({ type: "done", totals: { spent: spent.toString(), received: received.toString() } });
  } catch (error) {
    tell({ type: "failed", error: error instanceof Error ? error.message : String(error) });
  }
}
