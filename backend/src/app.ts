import express from "express";
import cors from "cors";
import helmet from "helmet";
import authRouter from "./routes/auth";
import adminRouter from "./routes/admin";
import driverRouter from "./routes/driver";

const app = express();

app.use(helmet());
app.use(cors());
app.use(express.json());

app.use("/api/auth", authRouter);
app.use("/api/admin", adminRouter);
app.use("/api/driver", driverRouter);

app.get("/api/health", (req, res) => {
  res.json({ status: "ok" });
});

export default app;
