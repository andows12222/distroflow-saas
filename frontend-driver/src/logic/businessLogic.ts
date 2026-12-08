import db from "../db/localDb";
import { computeNetDeposit, computeOutstanding, isActiveFinancialRow, lineAmount, returnAmount } from "./financialMath";

const active = isActiveFinancialRow;

// Calculate outstanding amount for a shop (offline-capable)
export async function calcOutstanding(shopId: number, useLocal = true) {
  const sales = await db.sales.where("shopId").equals(shopId).toArray();
  const payments = await db.payments.where("shopId").equals(shopId).toArray();
  const returns = await db.returns.where("shopId").equals(shopId).toArray();

  return computeOutstanding(sales, payments, returns);
}

// Calculate outstanding KG for a shop
export async function calcOutstandingKg(shopId: number) {
  const sales = await db.sales.where("shopId").equals(shopId).toArray();
  const payments = await db.payments.where("shopId").equals(shopId).toArray();
  const products = await db.products.toArray();

  const activeSales = sales.filter(active);
  const activePayments = payments.filter(active);
  const activeReturns = (await db.returns.where("shopId").equals(shopId).toArray()).filter(active);
  const totalSoldAmount = activeSales.reduce((sum, s) => sum + lineAmount(s), 0);
  const outstandingMoney = computeOutstanding(activeSales, activePayments, activeReturns);

  // Convert money outstanding to KG (approximate using average price)
  let totalKg = 0;
  for (const sale of activeSales) {
    const product = products.find((p) => p.id === sale.productId);
    if (product) {
      totalKg += sale.quantity * product.size_kg;
    }
  }

  const avgPricePerKg = totalKg > 0 ? totalSoldAmount / totalKg : 0;
  return avgPricePerKg > 0 ? outstandingMoney / avgPricePerKg : 0;
}

// Calculate net deposit for a session (what driver should hand over)
export async function calcNetDeposit(sessionId: number) {
  const payments = await db.payments.where("sessionId").equals(sessionId).toArray();
  const expenses = await db.expenses.where("sessionId").equals(sessionId).toArray();

  const totalCollected = payments.reduce((sum, p) => sum + p.amount, 0);
  const totalExpenses = expenses.reduce((sum, e) => sum + e.amount, 0);

  return {
    totalCollected,
    totalExpenses,
    netDeposit: totalCollected - totalExpenses,
  };
}

// Calculate spoilage cost for a session
export async function calcSpoilageCost(sessionId: number) {
  const returns = await db.returns
    .where("sessionId")
    .equals(sessionId)
    .filter((r) => active(r) && (r.reason === "spoiled" || r.reason === "discarded"))
    .toArray();

  return returns.reduce((sum, r) => sum + Number(r.quantity) * Number(r.unit_price), 0);
}

// Generate daily summary for driver end-of-day screen
export async function generateDailySummary(sessionId: number) {
  const [sales, payments, expenses, returns] = await Promise.all([
    db.sales.where("sessionId").equals(sessionId).toArray(),
    db.payments.where("sessionId").equals(sessionId).toArray(),
    db.expenses.where("sessionId").equals(sessionId).toArray(),
    db.returns.where("sessionId").equals(sessionId).toArray(),
  ]);

  const products = await db.products.toArray();
  const shops = await db.shops.toArray();
  const productMap = new Map(products.map((p) => [p.id, p]));
  const shopMap = new Map(shops.map((s) => [s.id, s]));

  const activeSales = sales.filter(active);
  const activePayments = payments.filter(active);
  const activeExpenses = expenses.filter(active);
  const activeReturns = returns.filter(active);
  const totalSales = activeSales.reduce((sum, s) => sum + Number(s.quantity) * Number(s.unit_price), 0);
  const { totalCollected, totalExpenses, netDeposit } = computeNetDeposit(activePayments, activeExpenses);
  const totalReturns = activeReturns.reduce((sum, r) => sum + returnAmount(r), 0);

  // Per-product breakdown
  const productBreakdown: Record<
    number,
    { name: string; qty: number; amount: number }
  > = {};
  for (const sale of activeSales) {
    const p = productMap.get(sale.productId);
    if (!p) continue;
    if (!productBreakdown[sale.productId]) {
      productBreakdown[sale.productId] = { name: p.name, qty: 0, amount: 0 };
    }
    productBreakdown[sale.productId].qty += sale.quantity;
    productBreakdown[sale.productId].amount += sale.quantity * sale.unit_price;
  }

  return {
    totalSales,
    totalCollected,
    totalExpenses,
    totalReturns,
    netDeposit,
    shopsVisited: new Set(activeSales.map((s) => s.shopId)).size,
    productBreakdown: Object.values(productBreakdown),
    expenses: activeExpenses,
    sales: activeSales,
    payments: activePayments,
    returns: activeReturns,
  };
}
