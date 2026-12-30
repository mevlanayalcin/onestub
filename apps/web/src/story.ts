/** What the page knows about a run. Every value comes from the ledger. */

import type { DemoStep, RaceOutcome } from "@aegispq/sdk";

export interface Story {
  phase: "idle" | "running" | "done" | "failed";
  setup: Partial<Record<DemoStep["id"], { done: boolean; txHash?: string }>>;
  crash: {
    sentTx?: string;
    killed?: boolean;
    landedIn?: number;
    takenOver?: boolean;
    receipt?: { paidAt: string } | "none";
  };
  race: { started?: boolean; outcome?: RaceOutcome };
  vault?: string;
  totals?: { spent: string; received: string };
  error?: string;
}

export type StoryEvent =
  | { type: "start" }
  | { type: "setup"; step: DemoStep }
  | { type: "vault"; vault: string }
  | { type: "crash"; change: Story["crash"] }
  | { type: "race"; change: Story["race"] }
  | { type: "done"; totals: NonNullable<Story["totals"]> }
  | { type: "failed"; error: string };

export const EMPTY: Story = { phase: "idle", setup: {}, crash: {}, race: {} };

export function tell(story: Story, event: StoryEvent): Story {
  switch (event.type) {
    case "start":
      return { ...EMPTY, phase: "running" };
    case "setup": {
      const { id, status, txHash } = event.step;
      return { ...story, setup: { ...story.setup, [id]: { done: status === "done", txHash } } };
    }
    case "vault":
      return { ...story, vault: event.vault };
    case "crash":
      return { ...story, crash: { ...story.crash, ...event.change } };
    case "race":
      return { ...story, race: { ...story.race, ...event.change } };
    case "done":
      return { ...story, phase: "done", totals: event.totals };
    case "failed":
      return { ...story, phase: "failed", error: event.error };
  }
}

/** Stroops as XLM, exactly. */
export function xlm(stroops: bigint | string): string {
  const value = BigInt(stroops);
  const fraction = (value % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${value / 10_000_000n}${fraction ? `.${fraction}` : ""} XLM`;
}
