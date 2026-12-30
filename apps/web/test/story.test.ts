import { describe, expect, it } from "vitest";
import { EMPTY, tell, xlm, type StoryEvent } from "../src/story";

const play = (...events: StoryEvent[]) => events.reduce(tell, EMPTY);

describe("story", () => {
  it("keeps what is known about a payment when the next fact arrives", () => {
    const { crash } = play(
      { type: "start" },
      { type: "crash", change: { sentTx: "ab", killed: true } },
      { type: "crash", change: { landedIn: 7 } },
    );
    expect(crash).toEqual({ sentTx: "ab", killed: true, landedIn: 7 });
  });

  it("clears the previous run when it starts again", () => {
    const again = play(
      { type: "crash", change: { landedIn: 7 } },
      { type: "failed", error: "busy" },
      { type: "start" },
    );
    expect(again).toEqual({ ...EMPTY, phase: "running" });
  });

  it("keeps the evidence on screen when a run fails", () => {
    const failed = play(
      { type: "setup", step: { id: "vault", status: "done", txHash: "cd" } },
      { type: "failed", error: "busy" },
    );
    expect(failed.setup.vault).toEqual({ done: true, txHash: "cd" });
    expect(failed.error).toBe("busy");
  });

  it("shows stroops as exact XLM", () => {
    expect(xlm(20_000_000n)).toBe("2 XLM");
    expect(xlm("10000001")).toBe("1.0000001 XLM");
  });
});
