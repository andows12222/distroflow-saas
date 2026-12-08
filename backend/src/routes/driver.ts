import { Request, Router } from "express";
import { openDb } from "../db";

interface AuthRequest extends Request {
  user?: any;
}

const router = Router();

async function authorizeDriver(req: AuthRequest, res: any, next: any) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  if (!token) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  const db = await openDb();
  const user = await db.get("SELECT * FROM users WHERE token = ? AND role = 'driver'", token);
  if (!user) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  req.user = user;
  next();
}

router.use(authorizeDriver);

router.post("/sales", async (req: AuthRequest, res) => {
  const { shopId, productId, kgSold, totalPrice, routeSessionId } = req.body;
  const db = await openDb();
  const id = require("uuid").v4();
  await db.run(
    "INSERT INTO sales (id, shopId, productId, kgSold, totalPrice, date, driverId, routeSessionId) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    shopId,
    productId,
    kgSold,
    totalPrice,
    new Date().toISOString().slice(0, 10),
    req.user.id,
    routeSessionId
  );
  res.json({ id });
});

router.post("/payments", async (req: AuthRequest, res) => {
  const { shopId, amount, paymentType } = req.body;
  const db = await openDb();
  const id = require("uuid").v4();
  await db.run("INSERT INTO payments (id, shopId, amount, paymentType, date, driverId) VALUES (?, ?, ?, ?, ?, ?)", id, shopId, amount, paymentType, new Date().toISOString().slice(0, 10), req.user.id);
  res.json({ id });
});

router.post("/returns", async (req: AuthRequest, res) => {
  const { shopId, productId, kgDiscarded, reason } = req.body;
  const db = await openDb();
  const id = require("uuid").v4();
  await db.run("INSERT INTO returns (id, shopId, productId, kgDiscarded, reason, date, driverId) VALUES (?, ?, ?, ?, ?, ?, ?)", id, shopId, productId, kgDiscarded, reason, new Date().toISOString().slice(0, 10), req.user.id);
  res.json({ id });
});

router.post("/expenses", async (req: AuthRequest, res) => {
  const { type, amount, description } = req.body;
  const db = await openDb();
  const id = require("uuid").v4();
  await db.run("INSERT INTO expenses (id, type, amount, description, date, driverId) VALUES (?, ?, ?, ?, ?, ?)", id, type, amount, description, new Date().toISOString().slice(0, 10), req.user.id);
  res.json({ id });
});

router.get("/sync", async (req, res) => {
  const db = await openDb();
  const shops = await db.all("SELECT * FROM shops WHERE active = 1");
  const products = await db.all("SELECT * FROM products WHERE active = 1");
  res.json({ shops, products });
});

export default router;
