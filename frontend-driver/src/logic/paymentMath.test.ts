import { strict as assert } from "node:assert";
import { derivePaymentState } from "./paymentMath.ts";

assert.deepEqual(derivePaymentState("full", 400, 0, 125), {
  paymentAmount: 400,
  resultingDebt: 0,
  resultingProfileDebt: 125,
});

assert.deepEqual(derivePaymentState("partial", 400, 150, 125), {
  paymentAmount: 150,
  resultingDebt: 250,
  resultingProfileDebt: 375,
});

assert.deepEqual(derivePaymentState("outstanding", 400, 999, 125), {
  paymentAmount: 0,
  resultingDebt: 400,
  resultingProfileDebt: 525,
});

console.log("paymentMath tests passed");
