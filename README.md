# TEST — Terpadu Evaluasi Seleksi Tenaga

Platform penilaian **Skills Test** dan **Wawancara** seleksi tenaga kesehatan
(Dinas Kesehatan Kabupaten Kutai Kartanegara). Frontend statis + Cloudflare
Workers API + **Neon PostgreSQL** sebagai satu-satunya database.

- Data penilaian **seluruhnya di Neon** (tidak ada localStorage, tanpa database kedua).
- Perhitungan nilai **otomatis dan live** di sisi klien, **diverifikasi ulang di server** (server = sumber kebenaran).
- Pembatasan peran ditegakkan **di backend** (superadmin / tim rekrutmen).
- PDF Berita Acara A4 dengan identitas penilai asli + ruang tanda tangan basah.
- Audit trail untuk semua perubahan penting (skor lama → baru, kunci/buka, konfigurasi).

```
frontend/            HTML + CSS + JS statis (SPA hash-router, deploy ke GitHub Pages)
  css/style.css      tema Healthcare Government (navy, teal, putih, abu lembut)
  js/api.js          klien API (cookie HttpOnly + header anti-CSRF, retry offline)
  js/calc.js         kalkulasi live (harus sinkron dengan worker/src/calc.js)
  js/views/          login, dashboard, peserta, penilaian, hasil, admin, profil
worker/              Cloudflare Workers (satu-satunya jalur ke Neon)
  src/router.js      routing + sesi + CSRF + guard peran
  src/store.js       SATU tempat semua query SQL (parameterized, anti-injection)
  src/routes/        auth, admin, assessor, pdf
  src/calc.js        mesin perhitungan resmi (server-side)
  src/pdf.js         generator Berita Acara A4 (pdf-lib)
database/            schema.sql (DDL) + seed.sql (instrumen perawat PSC 119)
scripts/apply-sql.js terapkan skema/migrasi ke Neon
scripts/backup.js    cadangkan seluruh tabel ke backups/*.json
dev/                 server pengembangan lokal (pg-mem) + uji E2E otomatis
```

## 1. Siapkan database Neon

1. Buat proyek di [neon.tech](https://neon.tech) → salin **connection string** (`postgres://...`).
2. Terapkan skema dan data awal:

```bash
npm install
export DATABASE_URL="postgres://user:pass@host/db?sslmode=require"
node scripts/apply-sql.js database/schema.sql
node scripts/apply-sql.js database/seed.sql      # instrumen PSC 119 (opsional, dapat diedit dari UI)
node scripts/backup.js                            # uji koneksi + cadangan pertama
```

## 2. Deploy API ke Cloudflare Workers

```bash
npx wrangler secret put NEON_DATABASE_URL    # tempel connection string Neon
npx wrangler secret put BOOTSTRAP_TOKEN      # token acak sekali-pakai, mis. `openssl rand -hex 24`
# edit wrangler.toml → ALLOWED_ORIGINS = URL GitHub Pages Anda
npx wrangler deploy
```

Catat URL Worker, contoh `https://test-api-dinkes-kukar.<akun>.workers.dev`.

## 3. Deploy frontend ke GitHub Pages

1. Push repositori ini ke GitHub.
2. **Settings → Pages → Deploy from branch** (folder `/` … sebenarnya folder yang
   berisi `index.html`). Opsi paling sederhana: jadikan isi `frontend/` sebagai
   root yang dipublikasikan (branch `gh-pages` via `git subtree push`), atau
   gunakan GitHub Actions untuk menyalin `frontend/` ke artefak Pages.
3. Buka `frontend/config.js`, isi API:

```js
window.TEST_CONFIG = {
  API_BASE: "https://test-api-dinkes-kukar.<akun>.workers.dev",
  APP_NAME: "TEST — Terpadu Evaluasi Seleksi Tenaga",
};
```

Pastikan origin Pages (mis. `https://USERNAME.github.io`) terdaftar di
`ALLOWED_ORIGINS` (wrangler.toml / secret) — permintaan dari origin lain ditolak.

## 4. Inisialisasi akun superadmin pertama (aman)

Dilakukan **sekali**, langsung ke endpoint Worker:

```bash
curl -X POST https://<url-worker>/api/bootstrap \
  -H "Content-Type: application/json" \
  -H "Origin: https://USERNAME.github.io" \
  -H "x-test-csrf: 1" \
  -d '{"token":"<BOOTSTRAP_TOKEN>","username":"admin","password":"PasswordKuat!23","full_name":"Super Admin Dinkes"}'
```

- Endpoint ini hanya berhasil **selama belum ada superadmin aktif** (setelah itu: 409).
- Token salah → 403. Selanjutnya buat akun penguji dari menu **Manajemen Users**
  (password sementara ditampilkan sekali, wajib diganti saat login pertama).

## 5. Pengembangan & pengujian lokal

```bash
npm run dev       # server pg-mem di http://localhost:8788 (tanpa Neon)
npm test          # 97 pengujian E2E end-to-end (auth, skor, kunci, koreksi, PDF, audit)
```

Server dev menjalankan **kode produksi worker** dengan database pg-mem in-memory,
sehingga seluruh perilaku API dapat diuji tanpa menyentuh data Neon.

## 6. Operasional

- **Backup**: `node scripts/backup.js` (terjadwal via cron bila perlu) → `backups/backup-*.json`.
- **Migrasi skema**: tulis SQL baru di `database/`, terapkan dengan `scripts/apply-sql.js`.
- **Kegiatan & formasi**: menu *Pengaturan Sistem* (identitas kop PDF, kegiatan, formasi, penandatangan).
- **Bobot & kelulusan**: menu *Bobot & Kelulusan* (formula NA, jumlah penguji wajib, kategori, aturan critical fail).
- **Instrumen**: menu *Instrumen Skills Test* dan *Instrumen Wawancara* (materi, indikator kritis [K], komponen skala 1–5).

## 7. Rumus perhitungan

- Nilai materi skills = (Σ skor indikator) / (jumlah indikator × 4) × 100
- Nilai Skills Test = Σ (nilai materi × bobot) / Σ bobot — maksimal 100
- Nilai Wawancara = (Σ skor) / (jumlah komponen × 5) × 100
- **NA = Skills × W% + Wawancara × (100−W)%** (bobot dapat diubah superadmin, total wajib 100)
- Tanpa pembulatan antar-langkah; hasil akhir ditampilkan 2 desimal.
- Critical fail tercatat **terpisah dari nilai**; kebijakan (memaksa "Tidak
  direkomendasikan" atau hanya catatan) diatur superadmin.

## 8. Keamanan

- Password: PBKDF2-SHA256 (100.000 iterasi, salt acak per akun) — tidak pernah disimpan dalam teks biasa.
- Sesi: cookie **HttpOnly + SameSite=Strict**, kedaluwarsa teratur, dihapus saat logout/nonaktif.
- Anti-CSRF: verifikasi Origin + header kustom `x-test-csrf` pada semua mutasi.
- Anti-SQL injection: semua query parameterized di `store.js`; tidak ada SQL dari input pengguna.
- Anti-XSS: semua keluaran pengguna di-escape (`esc()`) sebelum dirender.
- Akun nonaktif tidak dapat login; sesinya langsung dihapus.
- Koneksi string Neon hanya ada di Worker (secret), tidak pernah dikirim ke browser.
