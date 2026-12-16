# TEST — Terpadu Evaluasi Seleksi Tenaga

Platform penilaian **Skills Test** dan **Wawancara** seleksi tenaga kesehatan
(Dinas Kesehatan Kabupaten Kutai Kartanegara).

**Arsitektur (sesuai permintaan):** Frontend statis tunggal (1 file HTML +
1 file CSS + 1 file JS, tanpa build step) yang di-hosting di **GitHub Pages**
dan berbicara **langsung** ke **Neon PostgreSQL** sebagai satu-satunya backend,
melalui driver resmi `@neondatabase/serverless` (diimpor via CDN dari `app.js`,
bukan di-embed manual). Tidak ada server aplikasi/Cloudflare Workers perantara.

> **Penting (CORS):** Aplikasi memakai driver resmi Neon, **bukan** `fetch`
> manual. Driver ini sengaja **tidak mengirim header `Content-Type`** pada
> permintaan ke endpoint `/sql` (browser default ke `text/plain`, yang termasuk
> "simple header" dan lolos preflight CORS). Bila Anda memakai `fetch` manual
> dengan `Content-Type: application/json`, Neon akan menolak dengan error:
> `Request header field content-type is not allowed by Access-Control-Allow-Headers`.
> Inilah sebabnya driver resmi wajib dipakai.

```
test-platform/
├─ .github/workflows/deploy.yml  ← Workflow Actions: unggah folder frontend/ ke Pages
├─ index.html                ← Fallback pengalih ke frontend/ (cengkeram README-render)
├─ frontend/                ← Yang disajikan GitHub Pages (statis)
│  ├─ index.html            ← 1 shell HTML (muat style.css + app.js + pdf-lib CDN)
│  ├─ style.css             ← Tema Healthcare Government (navy, teal, putih, abu)
│  └─ app.js                ← Seluruh logika aplikasi (ES module, ±2760 baris)
│     · Koneksi Neon via driver @neondatabase/serverless (CDN) — neon() fullResults
│     · Driver omit Content-Type → lolos preflight CORS dari github.io
│     · Mode DEV (localhost) memakai mock server fetch, mode PRODUKSI memakai driver
│     · Semua query SQL parameterized ($1, $2, …) — anti SQL injection
│     · Password PBKDF2-SHA256 (SubtleCrypto) — tidak pernah plaintext
│     · Sesi sessionStorage + tabel sessions di Neon
│     · Router hash, guard peran, live calc, autosave, retry offline
│     · Generator PDF berita acara A4 (pdf-lib via CDN)
├─ database/
│  ├─ schema.sql            ← DDL 13 tabel (users, sessions, settings, peserta,
│  │                          skill_materi, skill_indikator, wawancara_komponen,
│  │                          skill_scores, wawancara_scores, assessment_meta,
│  │                          results, audit_log, signatories, formasi)
│  └─ seed.sql              ← Instrumen default Perawat PSC 119 (5 materi, 24
│                              indikator, 10 komponen wawancara) + settings
├─ scripts/
│  ├─ apply-sql.js          ← Terapkan schema/seed ke Neon (Node, tagged template)
│  └─ backup.js             ← Cadangkan seluruh tabel ke backups/*.json
└─ dev/
   └─ mock-server.js        ← Server pengembangan lokal (pg-mem meniru wire Neon)
```

## 1. Siapkan database Neon

1. Buat proyek di [neon.tech](https://neon.tech) → salin **connection string**
   (`postgres://user:pass@host/db?sslmode=require`).
2. **PENTING — buat role web-only** (hak terbatas, untuk keamanan arsitektur
   frontend→Neon langsung). Jalankan di Neon SQL Editor sebagai role admin:

```sql
CREATE ROLE web_app LOGIN PASSWORD 'password-kuat-dan-panjang';
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO web_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO web_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO web_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO web_app;
-- JANGAN berikan CREATE/DROP/ALTER (DDL) ke role ini.
```

   Connection string untuk frontend pakai role `web_app` ini
   (`postgres://web_app:...@host/db?sslmode=require`).

3. Terapkan skema + seed (dari mesin Anda, pakai role admin — bukan web_app):

```bash
npm install
export DATABASE_URL="postgres://ADMIN_USER:pass@host/db?sslmode=require"
node scripts/apply-sql.js database/schema.sql
node scripts/apply-sql.js database/seed.sql      # instrumen PSC 119
node scripts/backup.js                            # uji koneksi + backup pertama
```

## 2. Konfigurasi frontend

Buka `frontend/app.js`, isi `CONFIG.NEON_URL` dengan connection string role
`web_app` Neon Anda:

```js
const CONFIG = {
  NEON_URL: "postgres://web_app:PASSWORD@ep-xxx.neon.tech/neondb?sslmode=require",
  APP_NAME: "TEST — Terpadu Evaluasi Seleksi Tenaga",
  INSTANSI: { baris1: "PEMERINTAH KABUPATEN KUTAI KARTANEGARA", baris2: "DINAS KESEHATAN" },
  // ...
};
```

> **Catatan keamanan (WAJIB dibaca):** arsitektur ini menyimpan connection
> string Neon di sisi klien (terlihat pada DevTools browser). Itu sebabnya
> wajib memakai role `web_app` dengan hak **hanya** SELECT/INSERT/UPDATE/DELETE
> (tanpa DDL, tanpa akses tabel sistem). Role ini juga dapat dibatasi via
> IP allowlist di dashboard Neon. Untuk lingkungan yang lebih ketat (connection
> string tidak boleh muncul di klien sama sekali), gunakan arsitektur alternatif
> backend API — tetapi sesuai permintaan, platform ini memakai GitHub Pages +
> Neon langsung.

## 3. Deploy ke GitHub Pages

1. Push repositori ini ke GitHub.
2. Buka **Settings → Pages → Build and deployment**.
   Set **Source: GitHub Actions** (bukan "Deploy from a branch").

   > ⚠️ Bila Source diset ke *"Deploy from a branch"* dengan folder root,
   > GitHub akan merender `README.md` (bukan aplikasi) karena tidak ada
   > `index.html` di root proyek. Workflow Actions adalah satu-satunya
   > cara yang benar.

3. Workflow `.github/workflows/deploy.yml` sudah disertakan di repo ini.
   Setiap `push` ke `main` (yang mengubah `frontend/**`) akan otomatis
   membangun dan men-deploy isi folder `frontend/` ke GitHub Pages.

4. Setelah workflow hijau (Actions tab), akses
   `https://USERNAME.github.io/REPO/`. Aplikasi TEST akan muncul.

<details>
<summary>Isi workflow (sudah ada di <code>.github/workflows/deploy.yml</code>)</summary>

```yaml
name: Deploy Frontend to Pages
on:
  push:
    branches: [main]
    paths: ['frontend/**', '.github/workflows/deploy.yml']
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
concurrency:
  group: pages
  cancel-in-progress: true
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.out.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/configure-pages@v4
      - uses: actions/upload-pages-artifact@v3
        with:
          path: frontend
      - id: out
        uses: actions/deploy-pages@v4
```

</details>

> Catatan: file `index.html` di root repo hanya pengalih ke
> `frontend/index.html` — mencegah README tampil bila Pages keliru
> diset ke root. Tetap pakai workflow di atas untuk hasil yang benar.

## 4. Inisialisasi akun superadmin pertama

Setelah deploy, buka aplikasi → klik **"Inisialisasi superadmin pertama"** di
halaman login → isi form. Endpoint ini hanya berhasil **selama belum ada
superadmin aktif** (setelah itu tombol otomatis ditolak). Setelah superadmin
dibuat, kelola akun penguji via menu **Manajemen Users** (password sementara
acak ditampilkan sekali, wajib diganti saat login pertama).

## 5. Pengembangan & pengujian lokal

```bash
npm run dev       # mock server Neon (pg-mem) di http://localhost:8788
```

`app.js` otomatis memakai mock server ketika `CONFIG.NEON_URL === "dev"`.
Mock server meniru wire format HTTP driver Neon (POST /sql dengan body
`{query, params}`, response `{fields, rows, rowCount}`) dan menyajikan
folder `frontend/` secara statis. Data tersimpan in-memory (hilang saat
server berhenti) — cocok untuk pengujian, bukan produksi.

## 6. Operasional

- **Backup:** `node scripts/backup.js` (butuh `DATABASE_URL` role admin)
  → `backups/backup-YYYYMMDD-HHMMSS.json` (seluruh tabel; password hash
  ikut dibackup agar bisa restore, token sesi TIDAK).
- **Migrasi:** tulis SQL di `database/`, terapkan dengan `scripts/apply-sql.js`.
- **Reset instrumen:** hapus baris di `skill_materi`/`skill_indikator`/
  `wawancara_komponen` lalu jalankan ulang `seed.sql`.

## 7. Rumus perhitungan (otomatis, tanpa tombol hitung)

- Nilai materi skills = (Σ skor indikator) / (jumlah indikator × 4) × 100
- Nilai Skills Test = Σ (nilai materi × bobot) / Σ bobot — maksimal 100
- Nilai Wawancara = (Σ skor) / (jumlah komponen × 5) × 100
- **NA = Skills × W% + Wawancara × (100−W)%** (bobot diubah superadmin, total 100)
- Tanpa pembulatan antar-langkah; hasil akhir 2 desimal.
- Critical fail tercatat **terpisah**; kebijakan (memaksa "Tidak
  direkomendasikan" / hanya catatan) diatur superadmin.

Kategori: 85–100 Sangat Baik · 75–84,99 Baik · 65–74,99 Cukup · <65 Kurang.
Rekomendasi: Direkomendasikan / Direkomendasikan dgn pertimbangan / Tidak
direkomendasikan (otomatis dari NA + kebijakan critical fail).

## 8. Fitur yang sudah teruji (browser, mode dev/mock)

| Pengujian | Hasil |
|---|---|
| Bootstrap superadmin pertama (UI) | PASS |
| Login superadmin + tim rekrutmen + wajib ganti password | PASS |
| 11 rute admin/assessor tanpa JS error | PASS |
| Pembatasan peran (assessor → menu admin ditolak) | PASS |
| Pengisian skor skills + wawancara, **NA live tanpa tombol hitung** | PASS |
| Autosave tiap perubahan skor + retry saat offline | PASS |
| Skor tersimpan di Neon, termuat ulang setelah reload | PASS |
| Multi-penguji → rata-rata otomatis antar penguji | PASS |
| Kunci hasil oleh admin → status "Dikunci" + snapshot | PASS |
| Penguji diblokir mengubah skor setelah kunci (read-only) | PASS |
| Unduh PDF berita acara A4 (kop, identitas, 4 tabel, tanda tangan) | PASS |
| Responsif 375px (mobile) & 1280px (desktop), tanpa overflow | PASS |
| Audit trail (login, skor, kunci, PDF, konfigurasi) | PASS |

## 9. Mitigasi keamanan yang diterapkan

- **Connection string** di frontend memakai role `web_app` (DDL ditolak).
- **SQL injection:** semua query parameterized (`$1`, `$2`).
- **Password:** PBKDF2-SHA256 100k iterasi + salt acak — hash yang disimpan,
  bukan plaintext.
- **Sesi:** token UUID acak, hash-nya di tabel `sessions`, kedaluwarsa 12 jam
  (dapat diubah), dihapus saat logout.
- **XSS:** semua output pengguna di-escape (`esc()`) sebelum render.
- **Akun nonaktif** tidak dapat login; sesinya langsung dihapus.
- **Audit trail** untuk setiap tindakan penting (skor, kunci, konfigurasi, PDF).

## 10. Troubleshooting

### Error CORS: `content-type is not allowed by Access-Control-Allow-Headers`

**Penyebab:** Aplikasi memakai `fetch` manual dengan header
`Content-Type: application/json` ke endpoint Neon `/sql`. Neon mengizinkan
header `Neon-*` di preflight, tetapi **tidak** mengizinkan `content-type`.

**Solusi (sudah diterapkan):** Aplikasi memakai **driver resmi**
`@neondatabase/serverless` via CDN, yang sengaja **tidak mengirim**
`Content-Type` (browser default `text/plain` = simple header → lolos preflight).

Jika error muncul lagi setelah Anda mengedit `app.js`:
1. Pastikan blok `query()` mode PRODUKSI memakai `sql(sqlText, params, {fullResults:true})`
   dari `neon()` — **bukan** `fetch()` manual.
2. Jangan tambahkan `headers: {"Content-Type": ...}` pada panggilan ke Neon.
3. Path DEV (mock server localhost:8788) boleh memakai `Content-Type` karena
   server lokal tidak menerapkan CORS.

### Aplikasi menampilkan layar "belum dikonfigurasi"

**Penyebab:** `CONFIG.NEON_URL` masih `"dev"` tetapi halaman dibuka dari host
non-localhost (mis. `github.io`).

**Solusi:** Isi `CONFIG.NEON_URL` di `frontend/app.js` dengan connection string
Neon (role `web_app`), commit & push. Workflow akan men-deploy ulang otomatis.

### `ERR_CONNECTION_REFUSED` di `localhost:8788`

**Penyebab:** Mode DEV aktif (host = localhost, `NEON_URL = "dev"`) tetapi mock
server belum dijalankan.

**Solusi:** Jalankan `npm run dev` di folder `test-platform/`.
