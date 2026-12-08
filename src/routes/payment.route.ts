import { Router } from "express";
import { authenticate } from "../middleware/auth.middleware";

import {
  uploadPaymentProof,
  getPendingPayments,
  getPaymentHistory,
} from "../controllers/payment.controller";

const router = Router();

// Semua endpoint pembayaran wajib login
router.use(authenticate);

// Customer mengirim bukti pembayaran
router.post("/proof", uploadPaymentProof);

// Admin melihat daftar pembayaran masuk
router.get("/pending", getPendingPayments);

// Admin melihat riwayat pembayaran yang sudah diverifikasi/ditolak
router.get("/history", getPaymentHistory);

export default router;
    