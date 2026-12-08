import { Router } from "express";
import { v4 as uuidv4 } from "uuid";
import bcrypt from "bcrypt";
import { openDb } from "../db";

const router = Router();

router.post("/login", async (req, res) => {
  const { username, password } = req.body;
  const db = await openDb();
  const user = await db.get("SELECT * FROM users WHERE username = ?", username);

  if (!user) {
    return res.status(401).json({ message: "Invalid credentials" });
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    return res.status(401).json({ message: "Invalid credentials" });
  }

  const token = uuidv4();
  await db.run("UPDATE users SET token = ? WHERE id = ?", token, user.id);

  res.json({ token, role: user.role, username: user.username });
});

router.post("/initialize", async (req, res) => {
  const db = await openDb();

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      passwordHash TEXT NOT NULL,
      role TEXT NOT NULL,
      active INTEGER NOT NULL,
      token TEXT
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sizeKg REAL NOT NULL,
      price REAL NOT NULL,
      active INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shops (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      route TEXT NOT NULL,
      active INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY,
      shopId TEXT NOT NULL,
      productId TEXT NOT NULL,
      kgSold REAL NOT NULL,
      totalPrice REAL NOT NULL,
      date TEXT NOT NULL,
      driverId TEXT NOT NULL,
      routeSessionId TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      shopId TEXT NOT NULL,
      amount REAL NOT NULL,
      paymentType TEXT NOT NULL,
      date TEXT NOT NULL,
      driverId TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS returns (
      id TEXT PRIMARY KEY,
      shopId TEXT NOT NULL,
      productId TEXT NOT NULL,
      kgDiscarded REAL NOT NULL,
      reason TEXT NOT NULL,
      date TEXT NOT NULL,
      driverId TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      amount REAL NOT NULL,
      description TEXT NOT NULL,
      date TEXT NOT NULL,
      driverId TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS route_sessions (
      id TEXT PRIMARY KEY,
      driverId TEXT NOT NULL,
      date TEXT NOT NULL,
      status TEXT NOT NULL
    );
  `);

  const adminExists = await db.get("SELECT 1 FROM users WHERE username = 'admin'");
  const driverExists = await db.get("SELECT 1 FROM users WHERE username = 'driver'");

  if (!adminExists) {
    const adminHash = await bcrypt.hash("9999", 10);
    await db.run("INSERT INTO users (id, username, passwordHash, role, active) VALUES (?, ?, ?, ?, ?)", uuidv4(), "admin", adminHash, "admin", 1);
  }

  if (!driverExists) {
    const driverHash = await bcrypt.hash("1234", 10);
    await db.run("INSERT INTO users (id, username, passwordHash, role, active) VALUES (?, ?, ?, ?, ?)", uuidv4(), "driver", driverHash, "driver", 1);
  }

  res.json({ message: "Database initialized" });
});

export default router;
