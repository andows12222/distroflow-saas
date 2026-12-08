import assert from "assert";
import {
  computeNetDeposit,
  computeOutstanding,
  computeRemainingStock,
} from "./financialMath.ts";

(() => {
  assert.strictEqual(
    computeOutstanding(
      [{ quantity: 2, unit_price: 100 }, { quantity: 1, unit_price: 50, voided_at: "now" }],
      [{ amount: 40 }],
      [{ quantity: 1, unit_price: 20 }],
      [{ amount: 10 }]
    ),
    130
  );
  assert.deepStrictEqual(
    computeNetDeposit([{ amount: 500 }], [{ amount: 75 }]),
    { totalCollected: 500, totalExpenses: 75, netDeposit: 425 }
  );
  assert.strictEqual(computeRemainingStock(10, 6, 2), 2);
  assert.strictEqual(computeRemainingStock(10, 11, 0), 0);
})();

export {};
