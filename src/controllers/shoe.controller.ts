import { Request, Response } from "express";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import { db } from "../config/database";

interface ShoeRow extends RowDataPacket {
  id: number;
  name: string;
  description: string | null;
  price: string | number;
  image_url: string | null;
  category: string | null;
  brand: string;
  sizes: string;
  is_available: number;
  created_at: Date;
}

function parseShoeId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const MAX_PRICE = 9_999_999_999.99;

function isValidPrice(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 && value <= MAX_PRICE;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();

    if (!/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(trimmed)) {
      return false;
    }

    const price = Number(trimmed);
    return Number.isFinite(price) && price >= 0 && price <= MAX_PRICE;
  }

  return false;
}

const DEFAULT_SIZES = "40,41,42,43,44";

function normalizeSizes(value: unknown): string | null {
  const parts: string[] = Array.isArray(value)
    ? value.map((v) => String(v))
    : typeof value === "string"
      ? value.split(",")
      : [];
  const valid: string[] = [];
  for (const raw of parts) {
    const token = raw.trim();
    if (!/^\d+(\.\d)?$/.test(token)) return null;
    if (!valid.includes(token)) valid.push(token);
  }
  return valid.length > 0 && valid.length <= 20 ? valid.join(",") : null;
}

export async function getShoes(_req: Request, res: Response) {
  try {
    const [shoes] = await db.query<ShoeRow[]>(
      "SELECT * FROM shoes ORDER BY id DESC",
    );

    return res.json({
      success: true,
      data: shoes,
    });
  } catch (error) {
    console.error("Get shoes error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal mengambil data sepatu",
    });
  }
}

export async function getShoeById(req: Request, res: Response) {
  const id = parseShoeId(req.params.id);

  if (id === null) {
    return res.status(400).json({
      success: false,
      message: "ID sepatu tidak valid",
    });
  }

  try {
    const [shoes] = await db.query<ShoeRow[]>("SELECT * FROM shoes WHERE id = ?", [
      id,
    ]);

    if (shoes.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Sepatu tidak ditemukan",
      });
    }

    return res.json({
      success: true,
      data: shoes[0],
    });
  } catch (error) {
    console.error("Get shoe detail error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal mengambil detail sepatu",
    });
  }
}

export async function createShoe(req: Request, res: Response) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Format data tidak valid",
    });
  }

  const { name, description, price, image_url, category, brand, sizes, is_available } = req.body;
  const brandValue =
    typeof brand === "string" && brand.trim() ? brand.trim() : "Nike";
  const normalizedSizes = sizes == null ? DEFAULT_SIZES : normalizeSizes(sizes);

  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 150 ||
    !isValidPrice(price) ||
    typeof category !== "string" ||
    !category.trim() ||
    category.trim().length > 100 ||
    (description != null && typeof description !== "string") ||
    (image_url != null && typeof image_url !== "string") ||
    (brand != null && (typeof brand !== "string" || brand.trim().length > 50)) ||
    normalizedSizes === null ||
    (is_available != null &&
      ![0, 1, false, true].includes(is_available))
  ) {
    return res.status(400).json({
      success: false,
      message: "Nama, harga, dan kategori wajib diisi dengan benar",
    });
  }

  try {
    const [result] = await db.query<ResultSetHeader>(
      `INSERT INTO shoes
      (name, description, price, image_url, category, brand, sizes, is_available)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name.trim(),
        description || null,
        Number(price),
        image_url || null,
        category.trim(),
        brandValue,
        normalizedSizes,
        is_available == null ? 1 : Number(Boolean(is_available)),
      ],
    );

    return res.status(201).json({
      success: true,
      message: "Sepatu berhasil ditambahkan",
      id: result.insertId,
    });
  } catch (error) {
    console.error("Create shoe error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal menambahkan sepatu",
    });
  }
}

export async function updateShoe(req: Request, res: Response) {
  const id = parseShoeId(req.params.id);

  if (id === null) {
    return res.status(400).json({
      success: false,
      message: "ID sepatu tidak valid",
    });
  }

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Format data tidak valid",
    });
  }

  const { name, description, price, image_url, category, brand, sizes, is_available } = req.body;
  const brandValue =
    typeof brand === "string" && brand.trim() ? brand.trim() : "Nike";
  const normalizedSizes = sizes == null ? DEFAULT_SIZES : normalizeSizes(sizes);

  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 150 ||
    !isValidPrice(price) ||
    typeof category !== "string" ||
    !category.trim() ||
    category.trim().length > 100 ||
    (description != null && typeof description !== "string") ||
    (image_url != null && typeof image_url !== "string") ||
    (brand != null && (typeof brand !== "string" || brand.trim().length > 50)) ||
    normalizedSizes === null ||
    (is_available != null &&
      ![0, 1, false, true].includes(is_available))
  ) {
    return res.status(400).json({
      success: false,
      message: "Data sepatu tidak valid",
    });
  }

  try {
    const [result] = await db.query<ResultSetHeader>(
      `UPDATE shoes SET
        name = ?,
        description = ?,
        price = ?,
        image_url = ?,
        category = ?,
        brand = ?,
        sizes = ?,
        is_available = ?
      WHERE id = ?`,
      [
        name.trim(),
        description || null,
        Number(price),
        image_url || null,
        category.trim(),
        brandValue,
        normalizedSizes,
        is_available ? 1 : 0,
        id,
      ],
    );

    if (result.affectedRows === 0) {
      const [shoes] = await db.query<ShoeRow[]>("SELECT id FROM shoes WHERE id = ?", [
        id,
      ]);

      if (shoes.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Sepatu tidak ditemukan",
        });
      }
    }

    return res.json({
      success: true,
      message: "Sepatu berhasil diperbarui",
    });
  } catch (error) {
    console.error("Update shoe error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal memperbarui sepatu",
    });
  }
}

export async function deleteShoe(req: Request, res: Response) {
  const id = parseShoeId(req.params.id);

  if (id === null) {
    return res.status(400).json({
      success: false,
      message: "ID sepatu tidak valid",
    });
  }

  try {
    const [result] = await db.query<ResultSetHeader>(
      "DELETE FROM shoes WHERE id = ?",
      [id],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Sepatu tidak ditemukan",
      });
    }

    return res.json({
      success: true,
      message: "Sepatu berhasil dihapus",
    });
  } catch (error) {
    console.error("Delete shoe error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal menghapus sepatu",
    });
  }
}
