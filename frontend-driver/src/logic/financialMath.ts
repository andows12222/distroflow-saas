export type FinancialRow = {
  quantity?: number | string;
  unit_price?: number | string;
  amount?: number | string;
  total_amount?: number | string;
  total_loss?: number | string;
  voided_at?: string | null;
  voidedAt?: string | null;
};

export function isActiveFinancialRow(row: FinancialRow) {
  return !row.voided_at && !row.voidedAt;
}

export function lineAmount(row: FinancialRow) {
  return Number(row.total_amount ?? Number(row.quantity || 0) * Number(row.unit_price || 0));
}

export function returnAmount(row: FinancialRow) {
  return Number(row.total_loss ?? Number(row.quantity || 0) * Number(row.unit_price || 0));
}

export function computeOutstanding(
  sales: FinancialRow[],
  payments: FinancialRow[],
  returns: FinancialRow[],
  settlements: FinancialRow[] = []
) {
  const totalSales = sales.filter(isActiveFinancialRow).reduce((sum, row) => sum + lineAmount(row), 0);
  const totalPayments = payments.filter(isActiveFinancialRow).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const totalReturns = returns.filter(isActiveFinancialRow).reduce((sum, row) => sum + returnAmount(row), 0);
  const totalSettlements = settlements.filter(isActiveFinancialRow).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  return Math.max(0, totalSales - totalReturns - totalPayments - totalSettlements);
}

export function computeNetDeposit(payments: FinancialRow[], expenses: FinancialRow[]) {
  const collected = payments.filter(isActiveFinancialRow).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const spent = expenses.filter(isActiveFinancialRow).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  return { totalCollected: collected, totalExpenses: spent, netDeposit: collected - spent };
}

export function computeRemainingStock(loaded: number, sold: number, returned: number) {
  return Math.max(0, Number(loaded) - Number(sold) - Number(returned));
}
