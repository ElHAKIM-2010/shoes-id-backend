import express, { ErrorRequestHandler } from "express";
import cors, { CorsOptions } from "cors";
import rateLimit from "express-rate-limit";

import authRoutes from "./routes/auth.route";
import shoeRoutes from "./routes/shoe.route";
import orderRoutes from "./routes/order.route";
import paymentRoutes from "./routes/payment.route";

const app = express();

const LOCAL_DEV_ORIGIN =
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

function isOriginAllowed(origin: string | undefined): boolean {
  // Request tanpa Origin datang dari aplikasi mobile/curl, bukan browser.
  if (!origin) return true;

  const configuredOrigins = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (configuredOrigins.includes("*")) return true;
  if (configuredOrigins.length > 0) {
    return configuredOrigins.includes(origin);
  }

  // Tanpa konfigurasi, hanya izinkan dev server lokal.
  return LOCAL_DEV_ORIGIN.test(origin);
}

const corsOptions: CorsOptions = {
  origin(origin, callback) {
    callback(null, isOriginAllowed(origin));
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  maxAge: 600,
  optionsSuccessStatus: 204,
};

app.disable("x-powered-by");
app.use(cors(corsOptions));
app.use(express.json());

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: {
    success: false,
    message: "Terlalu banyak percobaan. Silakan coba lagi nanti.",
  },
});

app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);

app.use("/api/auth", authRoutes);
app.use("/api/shoes", shoeRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/payments", paymentRoutes);

app.get("/", (_req, res) => {
  res.json({
    success: true,
    message: "SHOES.ID API is running!",
  });
});

app.use((_req, res) => {
  res.status(404).json({
    success: false,
    message: "Endpoint tidak ditemukan",
  });
});

const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof SyntaxError && "body" in error) {
    return res.status(400).json({
      success: false,
      message: "Format JSON tidak valid",
    });
  }

  console.error("Unhandled request error:", error);

  return res.status(500).json({
    success: false,
    message: "Terjadi kesalahan pada server",
  });
};

app.use(errorHandler);

export default app;
