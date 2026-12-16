/**
 * Konfigurasi frontend TEST.
 * - Mode dev (same-origin): biarkan API_BASE = "".
 * - Produksi (GitHub Pages → Cloudflare Workers): isi dengan URL Worker, contoh:
 *     API_BASE: "https://test-api-dinkes-kukar.NAMA-ANDA.workers.dev"
 *   Origin Pages harus terdaftar di ALLOWED_ORIGINS (wrangler.toml / secret).
 */
window.TEST_CONFIG = {
  API_BASE: "",
  APP_NAME: "TEST — Terpadu Evaluasi Seleksi Tenaga",
};
