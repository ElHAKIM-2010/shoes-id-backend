# Dokumentasi Diagram - Shoes.id

Dokumentasi ini dibuat berdasarkan inspeksi source code Shoes.id aktual (folder `backend/src/`, `backend/database/schema.sql`, `backend/database/seed.sql`, dan `frontend/lib/`) pada tanggal 2026-12-08.

## Isi
- `Shoes.id-Diagrams.drawio` - Gabungan semua diagram dalam satu file multi-halaman (9 halaman: 1 ERD, 2 Class Diagram, 3 Use Case, 4-8 Activity, 9 Database Schema). Buka file ini untuk melihat semua halaman sekaligus di draw.io.
- `01-ERD.drawio` - Entity Relationship Diagram berdasarkan skema database `shoes_id` aktual (tabel `shoes` dengan brand & daftar ukuran, `order_items` dengan snapshot ukuran).
- `02-Class-Diagram.drawio` - Diagram komponen/class modul backend aktual (Express + TypeScript) dan frontend Flutter. Bukan ORM model class karena source code tidak menggunakan class entity ORM terpisah.
- `03-Use-Case.drawio` - Use case berdasarkan route, middleware, dan controller aktual (peran `customer` dan `admin`).
- `04-Activity-Diagram.drawio` - Activity diagram multi-halaman (Login, Pemesanan Customer, Pembayaran Upload Bukti, Verifikasi Pembayaran Admin, Pengelolaan Sepatu Admin).
- `05-Database-Schema.drawio` - Diagram tabel skema database (layout grid 2x3 dengan legenda PK/FK/AI).
- `05-Database-Schema.md` - Tabel skema database lengkap (kamus data per kolom).

## Catatan Akurasi
- ERD mengikuti `backend/database/schema.sql` dan sinkronisasi runtime `backend/src/config/database.ts` (`ensureApplicationSchema()` / `ensureOrderDeliverySchema()`), termasuk kolom `shoes.brand`, `shoes.sizes`, dan `order_items.size`.
- Use case hanya mencakup endpoint yang benar-benar ada di route/controller backend Shoes.id (`/api/auth`, `/api/shoes`, `/api/orders`, `/api/payments`).
- Activity diagram mengikuti validasi tipe pesanan `pickup`/`delivery`, validasi ukuran sepatu terhadap daftar ukuran produk, transaksi pembuatan order, idempotency, dan aturan status pembayaran/pesanan yang ditemukan di source code.
- Role yang ditemukan: `admin` dan `customer`.
- Admin tidak dibuat lewat endpoint register publik; akun admin disiapkan lewat `npm run seed:admin` (`backend/src/scripts/seed-admin.ts`).

## Keterbatasan
- File sumber utama adalah `.drawio` (buka di draw.io / app.diagrams.net). Export PNG dilakukan dari draw.io lewat menu **File > Export as** — PNG hasil export Seduh Coffee sebelumnya tidak dipakai ulang di sini.
- Tidak ada integrasi payment gateway eksternal; "pembayaran" berupa metode cash/qris/transfer + URL bukti pembayaran + verifikasi admin manual.
- Diagram ERD, class, use case, dan activity berfokus pada backend dan alur sistem; tampilan layar frontend terdokumentasi pada kode `frontend/lib/screens/`.
