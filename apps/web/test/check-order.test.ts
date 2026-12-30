import { describe, expect, it } from "vitest";
import { CHECK_ORDER } from "../src/panels/FailoverSimulator";

describe("failover simulator check order", () => {
  it("checks the session before AlreadyPaid", () => {
    const paid = CHECK_ORDER.indexOf("AlreadyPaid");
    for (const check of [
      "SessionNotFound",
      "SessionRevoked",
      "SessionFrozen",
      "SessionExpired",
    ] as const) {
      expect(CHECK_ORDER.indexOf(check)).toBeGreaterThanOrEqual(0);
      expect(CHECK_ORDER.indexOf(check)).toBeLessThan(paid);
    }
    expect([...CHECK_ORDER]).toEqual([
      "SessionNotFound",
      "SessionRevoked",
      "SessionFrozen",
      "SessionExpired",
      "InvoiceNotFound",
      "AlreadyPaid",
      "InvoiceRevoked",
      "InvoiceExpired",
      "NonPositiveAmount",
      "AmountMismatch",
      "WrongAsset",
      "AgentNotAuthorizedForInvoice",
      "TokenNotAllowed",
      "DestinationNotAllowed",
      "PerTxCapExceeded",
      "HighValueRequiresRoot",
      "EpochLimitExceeded",
      "BudgetExceeded",
    ]);
  });
});
