import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { RowDataPacket, ResultSetHeader } from "mysql2";
import { getJwtSecret } from "../config/auth";
import { db } from "../config/database";

interface UserRow extends RowDataPacket {
  id: number;
  name: string;
  email: string;
  password: string;
  role: "admin" | "customer";
}

interface ProfileRow extends RowDataPacket {
  id: number;
  name: string;
  email: string;
  role: "admin" | "customer";
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function register(req: Request, res: Response) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Format data tidak valid",
    });
  }

  const { name, email, password } = req.body;

  if (!name || !email || !password) {
    return res.status(400).json({
      success: false,
      message: "Semua field wajib diisi",
    });
  }

  if (
    typeof name !== "string" ||
    typeof email !== "string" ||
    typeof password !== "string"
  ) {
    return res.status(400).json({
      success: false,
      message: "Format data tidak valid",
    });
  }

  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();

  if (
    !cleanName ||
    cleanName.length > 100 ||
    cleanEmail.length > 150 ||
    !EMAIL_PATTERN.test(cleanEmail)
  ) {
    return res.status(400).json({
      success: false,
      message: "Nama atau email tidak valid",
    });
  }

  if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
    return res.status(400).json({
      success: false,
      message: "Password harus 8-72 byte",
    });
  }

  try {
    const [existingUsers] = await db.execute<UserRow[]>(
      "SELECT id FROM users WHERE email = ?",
      [cleanEmail],
    );

    if (existingUsers.length > 0) {
      return res.status(409).json({
        success: false,
        message: "Email sudah terdaftar",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const [result] = await db.execute<ResultSetHeader>(
      `INSERT INTO users (name, email, password, role)
       VALUES (?, ?, ?, 'customer')`,
      [cleanName, cleanEmail, hashedPassword],
    );

    const token = jwt.sign(
      { userId: result.insertId, role: "customer" },
      getJwtSecret(),
      { expiresIn: "1d" },
    );

    return res.status(201).json({
      success: true,
      message: "Registrasi berhasil",
      data: {
        user: {
          id: result.insertId,
          name: cleanName,
          email: cleanEmail,
          role: "customer",
        },
        token,
      },
    });
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        success: false,
        message: "Email sudah terdaftar",
      });
    }

    console.error("Register error:", error);

    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan pada server",
    });
  }
}

export async function login(req: Request, res: Response) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      success: false,
      message: "Format data tidak valid",
    });
  }

  const { email, password } = req.body;

  if (
    typeof email !== "string" ||
    typeof password !== "string" ||
    !email.trim() ||
    !password
  ) {
    return res.status(400).json({
      success: false,
      message: "Email dan password wajib diisi",
    });
  }

  const cleanEmail = email.trim().toLowerCase();

  if (cleanEmail.length > 150 || !EMAIL_PATTERN.test(cleanEmail)) {
    return res.status(400).json({
      success: false,
      message: "Format email tidak valid",
    });
  }

  try {
    const [users] = await db.execute<UserRow[]>(
      "SELECT id, name, email, password, role FROM users WHERE email = ?",
      [cleanEmail],
    );

    if (users.length === 0) {
      return res.status(401).json({
        success: false,
        message: "Email atau password salah",
      });
    }

    const user = users[0];
    const isPasswordValid = await bcrypt.compare(password, user.password);

    if (!isPasswordValid) {
      return res.status(401).json({
        success: false,
        message: "Email atau password salah",
      });
    }

    const token = jwt.sign(
      { userId: user.id, role: user.role },
      getJwtSecret(),
      { expiresIn: "1d" },
    );

    return res.status(200).json({
      success: true,
      message: "Login berhasil",
      data: {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
        token,
      },
    });
  } catch (error) {
    console.error("Login error:", error);

    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan pada server",
    });
  }
}

export async function getProfile(req: Request, res: Response) {
  try {
    const [users] = await db.execute<ProfileRow[]>(
      "SELECT id, name, email, role FROM users WHERE id = ?",
      [req.user!.userId],
    );

    if (users.length === 0) {
      return res.status(401).json({
        success: false,
        message: "Sesi tidak valid, silakan login ulang",
      });
    }

    const user = users[0];

    return res.json({
      success: true,
      message: "Autentikasi berhasil",
      data: {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    });
  } catch (error) {
    console.error("Get profile error:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal mengambil data pengguna",
    });
  }
}
    