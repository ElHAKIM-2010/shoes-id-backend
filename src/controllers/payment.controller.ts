import { Request, Response } from "express";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import { db } from "../config/database";
import { buildPaginationMeta, parsePagination } from "../utils/pagination";

type OrderStatusWire =
  | "waiting"
  | "processing"
  | "packed"
  | "ready"
  | "delivering"
  | "completed"
  | "cancelled";

interface PaymentOrderRow extends RowDataPacket {
  id: number;
  payment_method: "cash" | "qris" | "transfer";
  payment_status: "unpaid" | "pending" | "paid" | "rejected";
  order_status: OrderStatusWire;
}

interface PendingPaymentRow extends RowDataPacket {
  order_id: number;
  user_id: number;
  customer_name: string;
  customer_email: string;
  total_price: string | number;
  payment_method: "cash" | "qris" | "transfer";
  payment_status: "pending";
  payment_proof_url: string;
  created_at: Date;
}

interface PaymentHistoryRow extends RowDataPacket {
  order_id: number;
  user_id: number;
  customer_name: string;
  customer_email: string;
  total_price: string | number;
  payment_method: "cash" | "qris" | "transfer";
  payment_status: "paid" | "rejected";
  payment_proof_url: string | null;
  order_status: OrderStatusWire;
  created_at: Date;
  verified_at: Date | null;
  verified_by: string | null;
}

function parsePositiveInteger(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function isValidProofUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) {
    return false;
  }

  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export async function uploadPaymentProof(req: Request, res: Response) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Format data tidak valid",
    });
  }

  const userId = req.user!.userId;
  const orderId = parsePositiveInteger(req.body.order_id);
  const { payment_proof_url } = req.body;

  if (orderId === null || !isValidProofUrl(payment_proof_url)) {
    return res.status(400).json({
      success: false,
      message: "Order ID dan URL bukti pembayaran yang valid wajib diisi",
    });
  }

  try {
    const [orders] = await db.query<PaymentOrderRow[]>(
      `SELECT id, payment_method, payment_status, order_status
       FROM orders
       WHERE id = ? AND user_id = ?`,
      [orderId, userId],
    );

    if (orders.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Pesanan tidak ditemukan",
      });
    }

    if (["cancelled", "completed"].includes(orders[0].order_status)) {
      return res.status(400).json({
        success: false,
        message: "Pesanan sudah selesai atau dibatalkan, bukti pembayaran tidak dapat dikirim",
      });
    }

    if (orders[0].payment_method === "cash") {
      return res.status(400).json({
        success: false,
        message: "Pembayaran tunai tidak memerlukan bukti pembayaran",
      });
    }

    if (!["unpaid", "rejected"].includes(orders[0].payment_status)) {
      return res.status(400).json({
        success: false,
        message: "Pesanan tidak dapat menerima bukti pembayaran",
      });
    }

    const [result] = await db.query<ResultSetHeader>(
      `UPDATE orders
       SET payment_status = 'pending', payment_proof_url = ?
       WHERE id = ?
       AND user_id = ?
       AND payment_status IN ('unpaid', 'rejected')
       AND order_status NOT IN ('cancelled', 'completed')`,
      [payment_proof_url.trim(), orderId, userId],
    );

    if (result.affectedRows === 0) {
      return res.status(409).json({
        success: false,
        message: "Status pembayaran sudah berubah, muat ulang pesanan",
      });
    }

    return res.json({
      success: true,
      message: "Bukti pembayaran berhasil dikirim",
      data: {
        order_id: orderId,
        payment_proof_url: payment_proof_url.trim(),
        payment_status: "pending",
      },
    });
  } catch (error) {
    console.error("Upload payment proof error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal mengirim bukti pembayaran",
    });
  }
}

export async function getPendingPayments(req: Request, res: Response) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Akses hanya untuk admin",
    });
  }

  const { page, limit, offset } = parsePagination(req.query);

  try {
    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total
       FROM orders
       WHERE payment_status = 'pending'
       AND payment_proof_url IS NOT NULL`,
    );

    const total = Number(countRows[0]?.total ?? 0);

    const [payments] = await db.query<PendingPaymentRow[]>(
      `SELECT
        orders.id AS order_id,
        orders.user_id,
        users.name AS customer_name,
        users.email AS customer_email,
        orders.total_price,
        orders.payment_method,
        orders.payment_status,
        orders.payment_proof_url,
        orders.created_at
       FROM orders
       INNER JOIN users ON orders.user_id = users.id
       WHERE orders.payment_status = 'pending'
       AND orders.payment_proof_url IS NOT NULL
       ORDER BY orders.created_at DESC, orders.id DESC
       LIMIT ? OFFSET ?`,
      [limit, offset],
    );

    return res.json({
      success: true,
      total: payments.length,
      data: payments,
      meta: buildPaginationMeta(page, limit, total),
    });
  } catch (error) {
    console.error("Get pending payments error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal mengambil daftar pembayaran",
    });
  }
}

export async function getPaymentHistory(req: Request, res: Response) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Akses hanya untuk admin",
    });
  }

  const { page, limit, offset } = parsePagination(req.query);
  const statusFilter = req.query.status;

  if (
    statusFilter !== undefined &&
    statusFilter !== "paid" &&
    statusFilter !== "rejected"
  ) {
    return res.status(400).json({
      success: false,
      message: "Status riwayat harus paid atau rejected",
    });
  }

  const conditions = ["orders.payment_status IN ('paid', 'rejected')"];
  const params: unknown[] = [];

  if (statusFilter === "paid" || statusFilter === "rejected") {
    conditions.push("orders.payment_status = ?");
    params.push(statusFilter);
  }

  const whereClause = ` WHERE ${conditions.join(" AND ")}`;

  try {
    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM orders${whereClause}`,
      params,
    );

    const total = Number(countRows[0]?.total ?? 0);

    const [payments] = await db.query<PaymentHistoryRow[]>(
      `SELECT
        orders.id AS order_id,
        orders.user_id,
        customers.name AS customer_name,
        customers.email AS customer_email,
        orders.total_price,
        orders.payment_method,
        orders.payment_status,
        orders.payment_proof_url,
        orders.order_status,
        orders.created_at,
        confirmations.verified_at,
        verifier.name AS verified_by
       FROM orders
       INNER JOIN users AS customers ON customers.id = orders.user_id
       LEFT JOIN payment_confirmations AS confirmations
         ON confirmations.id = (
           SELECT latest.id
           FROM payment_confirmations AS latest
           WHERE latest.order_id = orders.id
           ORDER BY latest.id DESC
           LIMIT 1
         )
       LEFT JOIN users AS verifier ON verifier.id = confirmations.admin_id
       ${whereClause}
       ORDER BY COALESCE(confirmations.verified_at, orders.created_at) DESC,
                orders.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return res.json({
      success: true,
      total: payments.length,
      data: payments,
      meta: buildPaginationMeta(page, limit, total),
    });
  } catch (error) {
    console.error("Get payment history error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal mengambil riwayat pembayaran",
    });
  }
}
