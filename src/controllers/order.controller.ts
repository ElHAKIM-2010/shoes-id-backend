import { Request, Response } from "express";
import { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db } from "../config/database";
import { buildPaginationMeta, parsePagination } from "../utils/pagination";

interface ShoeForOrder extends RowDataPacket {
  id: number;
  name: string;
  price: string | number;
  is_available: number;
  sizes: string;
}

interface OrderRow extends RowDataPacket {
  id: number;
  user_id: number;
  order_type: "pickup" | "delivery";
  recipient_name: string | null;
  recipient_phone: string | null;
  delivery_address: string | null;
  total_price: string | number;
  payment_method: "cash" | "qris" | "transfer";
  payment_status: "unpaid" | "pending" | "paid" | "rejected";
  payment_proof_url: string | null;
  order_status:
    | "waiting"
    | "processing"
    | "packed"
    | "ready"
    | "delivering"
    | "completed"
    | "cancelled";
  notes: string | null;
  created_at: Date;
  customer_name?: string | null;
  customer_email?: string | null;
}

type OrderStatusWire =
  | "waiting"
  | "processing"
  | "packed"
  | "ready"
  | "delivering"
  | "completed"
  | "cancelled";

type OrderTypeWire = "pickup" | "delivery";

const ORDER_STATUSES: OrderStatusWire[] = [
  "waiting",
  "processing",
  "packed",
  "ready",
  "delivering",
  "completed",
  "cancelled",
];

function getAllowedNextStatuses(
  current: OrderStatusWire,
  orderType: OrderTypeWire,
): OrderStatusWire[] {
  switch (current) {
    case "waiting":
      return ["processing", "cancelled"];
    case "processing":
      return ["packed", "cancelled"];
    case "packed":
      return orderType === "delivery"
        ? ["delivering", "cancelled"]
        : ["ready", "cancelled"];
    case "ready":
      return ["completed", "cancelled"];
    case "delivering":
      return ["completed", "cancelled"];
    case "completed":
    case "cancelled":
      return [];
  }
}

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

interface IdempotencyRow extends RowDataPacket {
  idempotency_key: string;
  user_id: number;
  order_id: number | null;
}

function isOrderStatus(value: unknown): value is OrderStatusWire {
  return typeof value === "string" &&
    ORDER_STATUSES.includes(value as OrderStatusWire);
}


interface OrderItemRow extends RowDataPacket {
  id: number;
  order_id: number;
  shoe_id: number | null;
  shoe_name: string;
  size: string;
  quantity: number;
  price: string | number;
  subtotal: string | number;
}

function parsePositiveInteger(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function createOrder(req: Request, res: Response) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Data pesanan tidak valid",
    });
  }

  const {
    order_type,
    recipient_name,
    recipient_phone,
    delivery_address,
    payment_method,
    notes,
    items,
  } = req.body;

  if (
    !["pickup", "delivery"].includes(order_type) ||
    !["cash", "qris", "transfer"].includes(payment_method) ||
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 50 ||
    (notes != null && typeof notes !== "string") ||
    (notes != null && notes.length > 1000)
  ) {
    return res.status(400).json({
      success: false,
      message: "Data pesanan tidak valid",
    });
  }

  if (
    order_type === "delivery" &&
    (
      typeof recipient_name !== "string" ||
      !recipient_name.trim() ||
      recipient_name.trim().length > 100 ||
      typeof recipient_phone !== "string" ||
      !recipient_phone.trim() ||
      recipient_phone.trim().length > 30 ||
      !/^[0-9+()\-\s]+$/.test(recipient_phone.trim()) ||
      typeof delivery_address !== "string" ||
      !delivery_address.trim() ||
      delivery_address.trim().length > 500
    )
  ) {
    return res.status(400).json({
      success: false,
      message: "Nama penerima, nomor HP, dan alamat pengiriman wajib diisi untuk delivery",
    });
  }

  const rawIdempotencyKey = req.get("Idempotency-Key");

  if (rawIdempotencyKey && !IDEMPOTENCY_KEY_PATTERN.test(rawIdempotencyKey)) {
    return res.status(400).json({
      success: false,
      message: "Idempotency-Key tidak valid",
    });
  }

  const idempotencyKey = rawIdempotencyKey ?? null;

  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return res.status(400).json({
        success: false,
        message: "Data sepatu atau jumlah pesanan tidak valid",
      });
    }

    if (
      !Number.isInteger(Number(item.shoe_id)) ||
      Number(item.shoe_id) <= 0 ||
      !Number.isInteger(Number(item.quantity)) ||
      Number(item.quantity) <= 0 ||
      Number(item.quantity) > 99 ||
      typeof item.size !== "string" ||
      !item.size.trim() ||
      item.size.trim().length > 20
    ) {
      return res.status(400).json({
        success: false,
        message: "Data sepatu atau jumlah pesanan tidak valid",
      });
    }
  }

  let connection: PoolConnection | undefined;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const userId = req.user!.userId;
    let totalPrice = 0;
    const orderItems = [];

    if (idempotencyKey) {
      try {
        await connection.query(
          `INSERT INTO order_idempotency (idempotency_key, user_id)
           VALUES (?, ?)`,
          [idempotencyKey, userId],
        );
      } catch (error) {
        if ((error as { code?: string }).code !== "ER_DUP_ENTRY") {
          throw error;
        }

        await connection.rollback();

        const [records] = await db.query<IdempotencyRow[]>(
          `SELECT idempotency_key, user_id, order_id
           FROM order_idempotency
           WHERE idempotency_key = ?`,
          [idempotencyKey],
        );

        const record = records[0];

        if (!record || record.user_id !== userId) {
          return res.status(409).json({
            success: false,
            message: "Idempotency-Key sudah digunakan",
          });
        }

        if (record.order_id === null) {
          return res.status(409).json({
            success: false,
            message: "Pesanan dengan kunci ini sedang diproses, coba lagi",
          });
        }

        const [existingOrders] = await db.query<OrderRow[]>(
          "SELECT * FROM orders WHERE id = ?",
          [record.order_id],
        );

        if (existingOrders.length === 0) {
          return res.status(409).json({
            success: false,
            message: "Pesanan dengan kunci ini tidak ditemukan",
          });
        }

        const [existingItems] = await db.query<OrderItemRow[]>(
          "SELECT * FROM order_items WHERE order_id = ?",
          [record.order_id],
        );

        return res.status(200).json({
          success: true,
          message: "Pesanan sudah pernah dibuat",
          data: {
            ...existingOrders[0],
            order_id: record.order_id,
            items: existingItems,
          },
        });
      }
    }

    for (const item of items) {
      const [shoes] = await connection.query<ShoeForOrder[]>(
        `SELECT id, name, price, is_available, sizes
         FROM shoes
         WHERE id = ?
         FOR UPDATE`,
        [Number(item.shoe_id)],
      );

      if (shoes.length === 0) {
        await connection.rollback();
        return res.status(404).json({
          success: false,
          message: `Shoe ID ${item.shoe_id} tidak ditemukan`,
        });
      }

      const shoe = shoes[0];

      if (Number(shoe.is_available) !== 1) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: `Shoe ${shoe.name} sedang tidak tersedia`,
        });
      }

      const requestedSize = String(item.size).trim();
      const availableSizes = String(shoe.sizes ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!availableSizes.includes(requestedSize)) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: `Ukuran ${requestedSize} untuk sepatu ${shoe.name} tidak tersedia`,
        });
      }

      const quantity = Number(item.quantity);
      const price = Number(shoe.price);
      const subtotal = price * quantity;

      totalPrice += subtotal;

      orderItems.push({
        shoe_id: shoe.id,
        shoe_name: shoe.name,
        size: requestedSize,
        quantity,
        price,
        subtotal,
      });
    }

    const normalizedRecipientName =
      order_type === "delivery" ? recipient_name.trim() : null;
    const normalizedRecipientPhone =
      order_type === "delivery" ? recipient_phone.trim() : null;
    const normalizedDeliveryAddress =
      order_type === "delivery" ? delivery_address.trim() : null;
    const normalizedNotes = typeof notes === "string" && notes.trim() ? notes.trim() : null;

    const [orderResult] = await connection.query<ResultSetHeader>(
      `INSERT INTO orders
       (user_id, order_type, recipient_name, recipient_phone,
        delivery_address, total_price, payment_method, payment_status,
        order_status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'unpaid', 'waiting', ?)`,
      [
        userId,
        order_type,
        normalizedRecipientName,
        normalizedRecipientPhone,
        normalizedDeliveryAddress,
        totalPrice,
        payment_method,
        normalizedNotes,
      ],
    );

    const orderId = orderResult.insertId;

    for (const item of orderItems) {
      await connection.query(
        `INSERT INTO order_items
         (order_id, shoe_id, shoe_name, size, quantity, price, subtotal)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          orderId,
          item.shoe_id,
          item.shoe_name,
          item.size,
          item.quantity,
          item.price,
          item.subtotal,
        ],
      );
    }

    if (idempotencyKey) {
      await connection.query<ResultSetHeader>(
        `UPDATE order_idempotency
         SET order_id = ?
         WHERE idempotency_key = ? AND user_id = ?`,
        [orderId, idempotencyKey, userId],
      );
    }

    await connection.commit();

    return res.status(201).json({
      success: true,
      message: "Pesanan berhasil dibuat",
      data: {
        id: orderId,
        order_id: orderId,
        user_id: userId,
        order_type,
        recipient_name: normalizedRecipientName,
        recipient_phone: normalizedRecipientPhone,
        delivery_address: normalizedDeliveryAddress,
        total_price: totalPrice,
        payment_method,
        payment_status: "unpaid",
        order_status: "waiting",
        notes: normalizedNotes,
        items: orderItems,
      },
    });
  } catch (error) {
    if (connection) {
      await connection.rollback().catch(() => undefined);
    }

    console.error("Create order error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal membuat pesanan",
    });
  } finally {
    connection?.release();
  }
}

export async function getOrders(req: Request, res: Response) {
  try {
    const user = req.user!;
    const { page, limit, offset } = parsePagination(req.query);
    const statusFilter = req.query.order_status;

    if (statusFilter !== undefined && !isOrderStatus(statusFilter)) {
      return res.status(400).json({
        success: false,
        message: "Status pesanan tidak valid",
      });
    }

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (user.role === "customer") {
      conditions.push("orders.user_id = ?");
      params.push(user.userId);
    }

    if (isOrderStatus(statusFilter)) {
      conditions.push("orders.order_status = ?");
      params.push(statusFilter);
    }

    const whereClause =
      conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";

    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM orders${whereClause}`,
      params,
    );

    const total = Number(countRows[0]?.total ?? 0);

    const [orders] = await db.query<OrderRow[]>(
      `SELECT orders.*, users.name AS customer_name, users.email AS customer_email
       FROM orders
       INNER JOIN users ON users.id = orders.user_id${whereClause}
       ORDER BY orders.created_at DESC, orders.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return res.json({
      success: true,
      data: orders,
      meta: buildPaginationMeta(page, limit, total),
    });
  } catch (error) {
    console.error("Get orders error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal mengambil data pesanan",
    });
  }
}

export async function getOrderById(req: Request, res: Response) {
  const id = parsePositiveInteger(req.params.id);

  if (id === null) {
    return res.status(400).json({
      success: false,
      message: "ID pesanan tidak valid",
    });
  }

  try {
    const user = req.user!;

    let sql = `SELECT orders.*, users.name AS customer_name, users.email AS customer_email
               FROM orders
               INNER JOIN users ON users.id = orders.user_id
               WHERE orders.id = ?`;
    const params: unknown[] = [id];

    if (user.role === "customer") {
      sql += " AND orders.user_id = ?";
      params.push(user.userId);
    }

    const [orders] = await db.query<OrderRow[]>(sql, params);

    if (orders.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Pesanan tidak ditemukan",
      });
    }

    const [items] = await db.query<OrderItemRow[]>(
      "SELECT * FROM order_items WHERE order_id = ?",
      [id],
    );

    return res.json({
      success: true,
      data: {
        ...orders[0],
        items,
      },
    });
  } catch (error) {
    console.error("Get order detail error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal mengambil detail pesanan",
    });
  }
}

export async function updateOrderStatus(req: Request, res: Response) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Akses hanya untuk admin",
    });
  }

  const id = parsePositiveInteger(req.params.id);

  if (id === null) {
    return res.status(400).json({
      success: false,
      message: "ID pesanan tidak valid",
    });
  }

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Data status pesanan tidak valid",
    });
  }

  const { order_status } = req.body;

  if (!isOrderStatus(order_status)) {
    return res.status(400).json({
      success: false,
      message: "Status pesanan tidak valid",
    });
  }

  const nextStatus = order_status;
  let connection: PoolConnection | undefined;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.query<OrderRow[]>(
      `SELECT id, order_type, order_status, payment_status
       FROM orders
       WHERE id = ?
       FOR UPDATE`,
      [id],
    );

    if (orders.length === 0) {
      await connection.rollback();
      return res.status(404).json({
        success: false,
        message: "Pesanan tidak ditemukan",
      });
    }

    const order = orders[0];
    const currentStatus = order.order_status;

    if (currentStatus === nextStatus) {
      await connection.commit();
      return res.json({
        success: true,
        message: "Status pesanan tidak berubah",
        data: {
          order_id: id,
          order_status: nextStatus,
        },
      });
    }

    const allowedNextStatuses = getAllowedNextStatuses(
      currentStatus,
      order.order_type,
    );

    if (!allowedNextStatuses.includes(nextStatus)) {
      await connection.rollback();
      return res.status(409).json({
        success: false,
        message:
          `Status pesanan tidak dapat diubah dari ${currentStatus} ` +
          `ke ${nextStatus}`,
      });
    }

    if (nextStatus === "completed" && order.payment_status !== "paid") {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: "Pesanan harus lunas sebelum ditandai selesai",
      });
    }

    await connection.query<ResultSetHeader>(
      "UPDATE orders SET order_status = ? WHERE id = ?",
      [nextStatus, id],
    );

    await connection.commit();

    return res.json({
      success: true,
      message: "Status pesanan berhasil diperbarui",
      data: {
        order_id: id,
        order_status: nextStatus,
      },
    });
  } catch (error) {
    if (connection) {
      await connection.rollback().catch(() => undefined);
    }

    console.error("Update order status error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal memperbarui status pesanan",
    });
  } finally {
    connection?.release();
  }
}

export async function updatePaymentStatus(req: Request, res: Response) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Akses hanya untuk admin",
    });
  }

  const orderId = parsePositiveInteger(req.params.id);

  if (orderId === null) {
    return res.status(400).json({
      success: false,
      message: "ID pesanan tidak valid",
    });
  }

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Data pembayaran tidak valid",
    });
  }

  const { payment_status } = req.body;

  if (!["paid", "rejected"].includes(payment_status)) {
    return res.status(400).json({
      success: false,
      message: "Status pembayaran harus paid atau rejected",
    });
  }

  let connection: PoolConnection | undefined;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.query<OrderRow[]>(
      `SELECT id, payment_method, payment_status, payment_proof_url, order_status
       FROM orders
       WHERE id = ?
       FOR UPDATE`,
      [orderId],
    );

    if (orders.length === 0) {
      await connection.rollback();
      return res.status(404).json({
        success: false,
        message: "Pesanan tidak ditemukan",
      });
    }

    const order = orders[0];

    if (order.order_status === "cancelled") {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: "Pesanan sudah dibatalkan, pembayaran tidak dapat diubah",
      });
    }

    if (order.payment_status === "paid" || order.payment_status === payment_status) {
      await connection.rollback();
      return res.status(409).json({
        success: false,
        message: "Status pembayaran sudah diverifikasi",
      });
    }

    if (order.payment_method === "cash") {
      if (payment_status !== "paid" || order.payment_status !== "unpaid") {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: "Pembayaran tunai hanya dapat ditandai lunas dari status unpaid",
        });
      }
    } else {
      if (!order.payment_proof_url) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: "Bukti pembayaran belum dikirim",
        });
      }

      if (
        payment_status === "paid" &&
        !["pending", "rejected"].includes(order.payment_status)
      ) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: "Pembayaran belum dikirim atau sudah diverifikasi",
        });
      }

      if (
        payment_status === "rejected" &&
        order.payment_status !== "pending"
      ) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: "Hanya pembayaran yang menunggu verifikasi yang dapat ditolak",
        });
      }
    }

    await connection.query<ResultSetHeader>(
      "UPDATE orders SET payment_status = ? WHERE id = ?",
      [payment_status, orderId],
    );

    await connection.query<ResultSetHeader>(
      `INSERT INTO payment_confirmations
       (order_id, admin_id, proof_url, verification_status, verified_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [
        orderId,
        req.user!.userId,
        order.payment_proof_url,
        payment_status === "paid" ? "approved" : "rejected",
      ],
    );

    await connection.commit();

    return res.json({
      success: true,
      message:
        payment_status === "paid"
          ? "Pembayaran berhasil diverifikasi"
          : "Pembayaran berhasil ditolak",
      data: {
        order_id: orderId,
        payment_status,
      },
    });
  } catch (error) {
    if (connection) {
      await connection.rollback().catch(() => undefined);
    }

    console.error("Update payment status error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal memperbarui status pembayaran",
    });
  } finally {
    connection?.release();
  }
}
