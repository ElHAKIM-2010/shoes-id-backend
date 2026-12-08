# Skema Database - Shoes.id

Dokumentasi ini disusun berdasarkan `backend/database/schema.sql` dan sinkronisasi skema runtime pada `backend/src/config/database.ts` (fungsi `ensureApplicationSchema()` / `ensureOrderDeliverySchema()`).

## Ringkasan Tabel
- `users` - akun pengguna (admin/customer)
- `shoes` - katalog produk sepatu Nike
- `orders` - header pesanan
- `order_items` - detail item pesanan (termasuk ukuran)
- `payment_confirmations` - riwayat verifikasi pembayaran oleh admin
- `order_idempotency` - kunci idempotensi pembuatan order

## 1. Tabel `users`
| No | Nama Tabel | Nama Kolom | Tipe Data | Primary Key | Foreign Key | Nullable | Keterangan |
|---:|---|---|---|:---:|:---:|:---:|---|
| 1 | users | id | int | PK | - | NO | ID unik pengguna (AUTO_INCREMENT) |
| 2 | users | name | varchar(100) | - | - | NO | Nama pengguna |
| 3 | users | email | varchar(150) | - | - | NO | Email login, unik |
| 4 | users | password | varchar(255) | - | - | NO | Hash password (bcrypt) |
| 5 | users | role | enum('admin','customer') | - | - | YES (default 'customer') | Peran pengguna untuk otorisasi |
| 6 | users | created_at | timestamp | - | - | YES (default CURRENT_TIMESTAMP) | Waktu pembuatan akun |

## 2. Tabel `shoes`
| No | Nama Tabel | Nama Kolom | Tipe Data | Primary Key | Foreign Key | Nullable | Keterangan |
|---:|---|---|---|:---:|:---:|:---:|---|
| 1 | shoes | id | int | PK | - | NO | ID unik sepatu (AUTO_INCREMENT) |
| 2 | shoes | name | varchar(150) | - | - | NO | Nama model sepatu, contoh: Nike Air Max 90 |
| 3 | shoes | description | text | - | - | YES | Deskripsi sepatu |
| 4 | shoes | price | decimal(12,2) | - | - | NO | Harga satuan (Rp) |
| 5 | shoes | image_url | text | - | - | YES | URL gambar produk |
| 6 | shoes | category | varchar(100) | - | - | YES | Kategori/seri, contoh: Running, Lifestyle, Basketball |
| 7 | shoes | brand | varchar(50) | - | - | NO (default 'Nike') | Brand sepatu |
| 8 | shoes | sizes | varchar(100) | - | - | NO (default '40,41,42,43,44') | Daftar ukuran tersedia (EUR), pisah koma |
| 9 | shoes | is_available | tinyint(1) | - | - | YES (default 1) | Status ketersediaan produk (1=tersedia) |
| 10 | shoes | created_at | timestamp | - | - | YES (default CURRENT_TIMESTAMP) | Waktu pembuatan data produk |

## 3. Tabel `orders`
| No | Nama Tabel | Nama Kolom | Tipe Data | Primary Key | Foreign Key | Nullable | Keterangan |
|---:|---|---|---|:---:|:---:|:---:|---|
| 1 | orders | id | int | PK | - | NO | ID unik pesanan (AUTO_INCREMENT) |
| 2 | orders | user_id | int | - | FK -> users.id | NO | Pemilik/pemesan |
| 3 | orders | order_type | enum('pickup','delivery') | - | - | NO | Tipe pesanan: ambil di toko / diantar |
| 4 | orders | recipient_name | varchar(100) | - | - | YES | Nama penerima (wajib saat delivery) |
| 5 | orders | recipient_phone | varchar(30) | - | - | YES | Nomor HP penerima (wajib saat delivery) |
| 6 | orders | delivery_address | text | - | - | YES | Alamat pengiriman (wajib saat delivery) |
| 7 | orders | total_price | decimal(12,2) | - | - | NO | Total harga pesanan (hasil kalkulasi server) |
| 8 | orders | payment_method | enum('cash','qris','transfer') | - | - | NO | Metode pembayaran |
| 9 | orders | payment_status | enum('unpaid','pending','paid','rejected') | - | - | YES (default 'unpaid') | Status pembayaran |
| 10 | orders | payment_proof_url | text | - | - | YES | URL bukti pembayaran (non-cash) |
| 11 | orders | order_status | enum('waiting','processing','packed','ready','delivering','completed','cancelled') | - | - | YES (default 'waiting') | Status proses pesanan |
| 12 | orders | notes | text | - | - | YES | Catatan pesanan |
| 13 | orders | created_at | timestamp | - | - | YES (default CURRENT_TIMESTAMP) | Waktu pesanan dibuat |

## 4. Tabel `order_items`
| No | Nama Tabel | Nama Kolom | Tipe Data | Primary Key | Foreign Key | Nullable | Keterangan |
|---:|---|---|---|:---:|:---:|:---:|---|
| 1 | order_items | id | int | PK | - | NO | ID unik item pesanan (AUTO_INCREMENT) |
| 2 | order_items | order_id | int | - | FK -> orders.id | NO | Referensi ke pesanan |
| 3 | order_items | shoe_id | int | - | FK -> shoes.id (ON DELETE SET NULL) | YES | Referensi sepatu (bisa null jika produk dihapus) |
| 4 | order_items | shoe_name | varchar(150) | - | - | NO | Snapshot nama sepatu saat order dibuat |
| 5 | order_items | size | varchar(20) | - | - | NO (default '') | Ukuran sepatu yang dipilih customer (EUR) |
| 6 | order_items | quantity | int | - | - | NO | Jumlah item |
| 7 | order_items | price | decimal(12,2) | - | - | NO | Snapshot harga satuan saat order dibuat |
| 8 | order_items | subtotal | decimal(12,2) | - | - | NO | Subtotal item (price * quantity) |

## 5. Tabel `payment_confirmations`
| No | Nama Tabel | Nama Kolom | Tipe Data | Primary Key | Foreign Key | Nullable | Keterangan |
|---:|---|---|---|:---:|:---:|:---:|---|
| 1 | payment_confirmations | id | int | PK | - | NO | ID unik konfirmasi (AUTO_INCREMENT) |
| 2 | payment_confirmations | order_id | int | - | FK -> orders.id | NO | Pesanan yang diverifikasi |
| 3 | payment_confirmations | admin_id | int | - | FK -> users.id | NO | Admin yang melakukan verifikasi |
| 4 | payment_confirmations | proof_url | text | - | - | YES | URL bukti pembayaran yang diverifikasi |
| 5 | payment_confirmations | verification_status | enum('pending','approved','rejected') | - | - | YES (default 'pending') | Hasil verifikasi admin |
| 6 | payment_confirmations | verified_at | timestamp | - | - | YES | Waktu verifikasi |
| 7 | payment_confirmations | created_at | timestamp | - | - | YES (default CURRENT_TIMESTAMP) | Waktu record dibuat |

## 6. Tabel `order_idempotency`
| No | Nama Tabel | Nama Kolom | Tipe Data | Primary Key | Foreign Key | Nullable | Keterangan |
|---:|---|---|---|:---:|:---:|:---:|---|
| 1 | order_idempotency | idempotency_key | varchar(128) | PK | - | NO | Kunci idempotensi dari header `Idempotency-Key` |
| 2 | order_idempotency | user_id | int | - | FK -> users.id (ON DELETE CASCADE) | NO | Pemilik kunci/request order |
| 3 | order_idempotency | order_id | int | - | FK -> orders.id (ON DELETE CASCADE) | YES | Order yang dihasilkan (null saat sedang diproses) |
| 4 | order_idempotency | created_at | timestamp | - | - | YES (default CURRENT_TIMESTAMP) | Waktu kunci dibuat |

## Catatan Relasi
- `users (1) -> (N) orders` melalui `orders.user_id`
- `orders (1) -> (N) order_items` melalui `order_items.order_id`
- `shoes (1) -> (N) order_items` melalui `order_items.shoe_id` (opsional, `ON DELETE SET NULL`, snapshot nama/ukuran/harga tetap di `order_items`)
- `orders (1) -> (N) payment_confirmations` melalui `payment_confirmations.order_id`
- `users (1/admin) -> (N) payment_confirmations` melalui `payment_confirmations.admin_id`
- `users (1) -> (N) order_idempotency` melalui `order_idempotency.user_id`
- `orders (1) -> (0..1/N record key)` melalui `order_idempotency.order_id` (secara implementasi key unik; relasi FK mengizinkan referensi order)

## Catatan Keterbatasan / Sinkronisasi
- `backend/database/schema.sql` adalah sumber skema utama (database `shoes_id`).
- `backend/src/config/database.ts` menambah kolom delivery, `shoes.brand`, `shoes.sizes`, dan `order_items.size` secara defensif bila belum ada, memperluas enum `order_type`/`order_status` untuk database lama, dan membuat tabel `order_idempotency` jika belum ada.
- Tidak ditemukan migration framework terpisah; sinkronisasi skema dilakukan saat server start.
- Pembelian sepatu hanya mendukung tipe `pickup` (ambil di toko) dan `delivery` (diantar) — tidak ada konsep nomor meja seperti pada aplikasi kasir/kedai.
