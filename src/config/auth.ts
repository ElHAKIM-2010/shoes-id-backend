const MIN_SECRET_LENGTH = 32;

/**
 * Secret dipakai untuk menandatangani dan memverifikasi JWT.
 * Sengaja tidak ada fallback: kalau tidak dikonfigurasi, server harus gagal
 * start supaya token tidak bisa dipalsukan dengan nilai default.
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();

  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET wajib diisi minimal ${MIN_SECRET_LENGTH} karakter. ` +
        "Set nilainya di file .env sebelum menjalankan server.",
    );
  }

  return secret;
}

export function assertAuthConfig(): void {
  getJwtSecret();
}
