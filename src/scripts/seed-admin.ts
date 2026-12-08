import bcrypt from "bcryptjs";
import { db } from "../config/database";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readEnv(name: string): string {
  return (process.env[name] ?? "").trim();
}

function fail(message: string): never {
  console.error(`Seed admin gagal: ${message}`);
  process.exit(1);
}

async function main() {
  const name = readEnv("ADMIN_NAME") || "Admin Shoes.id";
  const email = readEnv("ADMIN_EMAIL").toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? "";

  if (!email || !EMAIL_PATTERN.test(email) || email.length > 150) {
    fail("ADMIN_EMAIL wajib diisi dengan format email yang valid");
  }

  if (name.length > 100) {
    fail("ADMIN_NAME maksimal 100 karakter");
  }

  if (
    password.length < 8 ||
    Buffer.byteLength(password, "utf8") > 72
  ) {
    fail("ADMIN_PASSWORD wajib diisi 8-72 byte");
  }

  const hashedPassword = await bcrypt.hash(password, 12);
  const connection = await db.getConnection();

  try {
    await connection.execute(
      `INSERT INTO users (name, email, password, role)
       VALUES (?, ?, ?, 'admin')
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         password = VALUES(password),
         role = 'admin'`,
      [name, email, hashedPassword],
    );

    console.log(`Admin siap dipakai: ${email}`);
  } finally {
    connection.release();
    await db.end();
  }
}

main().catch((error) => {
  console.error("Seed admin gagal:", error);
  process.exit(1);
});
