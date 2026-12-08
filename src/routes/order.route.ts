import { Router } from "express";
import { authenticate } from "../middleware/auth.middleware";

import {
  createOrder,
  getOrders,
  getOrderById,
  updateOrderStatus,
  updatePaymentStatus,
} from "../controllers/order.controller";

const router = Router();

// Semua endpoint order wajib login
router.use(authenticate);

// Customer dan admin
router.post("/", createOrder);
router.get("/", getOrders);
router.get("/:id", getOrderById);

// Khusus admin
router.patch("/:id/status", updateOrderStatus);
router.patch("/:id/payment-status", updatePaymentStatus);

export default router;
