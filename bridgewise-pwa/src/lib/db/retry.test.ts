import { describe, expect, it } from "vitest";
import { describeDbError, retryOnAbort } from "@/lib/db/retry";

const abort = (inner?: { name: string }) => Object.assign(new Error("Transaction aborted"), { name: "AbortError", inner });

describe("cancelled saves", () => {
  it("tries again after a bare 'Transaction aborted' and then succeeds", async () => {
    let n = 0;
    const out = await retryOnAbort(async () => {
      n += 1;
      if (n < 3) throw abort();
      return "saved";
    });
    expect(out).toBe("saved");
    expect(n).toBe(3);
  });

  it("gives up after three tries, and never retries other errors", async () => {
    let n = 0;
    await expect(retryOnAbort(async () => { n += 1; throw abort(); })).rejects.toThrow(/aborted/i);
    expect(n).toBe(3);
    let m = 0;
    await expect(retryOnAbort(async () => { m += 1; throw new Error("We could not find that product"); })).rejects.toThrow(/could not find/);
    expect(m).toBe(1);
  });

  it("explains a full phone and shows the cause otherwise", () => {
    expect(describeDbError(abort({ name: "QuotaExceededError" }), "x")).toMatch(/out of storage/i);
    expect(describeDbError(abort({ name: "ConstraintError" }), "x")).toMatch(/ConstraintError/);
    expect(describeDbError(abort(), "x")).toMatch(/Nothing was changed/);
    expect(describeDbError(new Error("Not enough"), "x")).toBe("Not enough");
  });
});
