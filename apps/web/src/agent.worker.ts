/** One agent in its own thread, so the page can kill it halfway through. */

import { runAgent, type AgentJob } from "@aegispq/sdk";

self.onmessage = async ({ data }: MessageEvent<AgentJob>) => {
  try {
    const outcome = await runAgent(data, (txHash) => self.postMessage({ sent: txHash }));
    self.postMessage({
      status: outcome.status,
      paidAt: outcome.status === "alreadyPaid" ? outcome.receipt?.firstSeenAt.toString() : undefined,
    });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
