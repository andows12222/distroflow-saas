import { Router } from "express";
import { openDb } from "../db";

const router = Router();

async function authorizeAdmin(req: any, res: any, next: any) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  if (!token) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  const db = await openDb();
  const user = await db.get("SELECT * FROM users WHERE token = ? AND role = 'admin'", token);
  if (!user) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  req.user = user;
  next();
}

router.use(authorizeAdmin);

router.get("/shops", async (req, res) => {
  const db = await openDb();
  const shops = await db.all("SELECT * FROM shops");
  res.json({ shops });
});

router.post("/shops", async (req, res) => {
  const { name, address, route, active } = req.body;
  const db = await openDb();
  const id = require("uuid").v4();
  await db.run("INSERT INTO shops (id, name, address, route, active) VALUES (?, ?, ?, ?, ?)", id, name, address, route, active ? 1 : 0);
  res.json({ id, name, address, route, active });
});

router.get("/products", async (req, res) => {
  const db = await openDb();
  const products = await db.all("SELECT * FROM products");
  res.json({ products });
});

router.post("/products", async (req, res) => {
  const { name, sizeKg, price, active } = req.body;
  const db = await openDb();
  const id = require("uuid").v4();
  await db.run("INSERT INTO products (id, name, sizeKg, price, active) VALUES (?, ?, ?, ?, ?)", id, name, sizeKg, price, active ? 1 : 0);
  res.json({ id, name, sizeKg, price, active });
});

router.put("/products/:id", async (req, res) => {
  const productId = req.params.id;
  const { name, sizeKg, price, active } = req.body;
  const db = await openDb();
  await db.run("UPDATE products SET name = ?, sizeKg = ?, price = ?, active = ? WHERE id = ?", name, sizeKg, price, active ? 1 : 0, productId);
  res.json({ id: productId, name, sizeKg, price, active });
});

router.get("/reports/daily", async (req, res) => {
  const { date } = req.query;
  const db = await openDb();
  const sales = await db.all("SELECT * FROM sales WHERE date = ?", date);
  const payments = await db.all("SELECT * FROM payments WHERE date = ?", date);
  const returns = await db.all("SELECT * FROM returns WHERE date = ?", date);
  const expenses = await db.all("SELECT * FROM expenses WHERE date = ?", date);
  res.json({ date, sales, payments, returns, expenses });
});

router.get("/outstanding", async (req, res) => {
  const db = await openDb();
  const shops = await db.all("SELECT * FROM shops");
  const results = await Promise.all(
    shops.map(async (shop: any) => {
      const totalKg = await db.get("SELECT SUM(kgSold) AS totalKg FROM sales WHERE shopId = ?", shop.id);
      const totalPaid = await db.get("SELECT SUM(amount) AS totalAmount FROM payments WHERE shopId = ?", shop.id);
      const totalReturnKg = await db.get("SELECT SUM(kgDiscarded) AS totalReturnKg FROM returns WHERE shopId = ?", shop.id);
      return {
        shopId: shop.id,
        shopName: shop.name,
        totalKgSold: totalKg?.totalKg ?? 0,
        totalPayments: totalPaid?.totalAmount ?? 0,
        totalReturnsKg: totalReturnKg?.totalReturnKg ?? 0,
      };
    })
  );
  res.json({ outstanding: results });
});

router.put("/users/:username/password", async (req, res) => {
  const { username } = req.params;
  const { password } = req.body;
  const db = await openDb();
  if (!password) {
    return res.status(400).json({ message: "Password is required" });
  }
  const hash = await (await import("bcrypt")).hash(password, 10);
  const result = await db.run("UPDATE users SET passwordHash = ? WHERE username = ?", hash, username);
  if (result.changes === 0) {
    return res.status(404).json({ message: "User not found" });
  }
  res.json({ message: "Password updated" });
});

router.get("/reports/summary", async (req, res) => {
  const { startDate, endDate } = req.query;
  const db = await openDb();
  const sales = await db.all(
    "SELECT date, SUM(totalPrice) AS totalRevenue, SUM(kgSold) AS totalKg FROM sales WHERE date >= ? AND date <= ? GROUP BY date",
    startDate,
    endDate
  );
  const expenses = await db.all(
    "SELECT date, SUM(amount) AS totalExpenses FROM expenses WHERE date >= ? AND date <= ? GROUP BY date",
    startDate,
    endDate
  );
  res.json({ startDate, endDate, sales, expenses });
});

export default router;
