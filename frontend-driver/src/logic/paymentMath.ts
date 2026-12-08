export type PaymentMode = "full" | "partial" | "outstanding";

export interface PaymentState {
  paymentAmount: number;
  resultingDebt: number;
  resultingProfileDebt: number;
}

export function derivePaymentState(
  mode: PaymentMode,
  netBillInput: number,
  enteredAmountInput: number,
  existingOutstandingInput: number
): PaymentState {
  const netBill = Math.max(0, Number(netBillInput) || 0);
  // Edit mode may pass a negative baseline when prior collections exceed the
  // edited entry's original debt. Preserve that credit until the new debt is
  // applied, then expose only a non-negative profile debt to the UI.
  const existingOutstanding = Number(existingOutstandingInput) || 0;
  const enteredAmount = Math.max(0, Number(enteredAmountInput) || 0);

  const paymentAmount = mode === "full"
    ? netBill
    : mode === "outstanding"
      ? 0
      : enteredAmount;
  const resultingDebt = mode === "outstanding"
    ? netBill
    : Math.max(0, netBill - paymentAmount);

  return {
    paymentAmount,
    resultingDebt,
    resultingProfileDebt: Math.max(0, existingOutstanding + resultingDebt),
  };
}
