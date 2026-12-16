/**
 * TEST - Cadangkan seluruh isi database Neon ke berkas JSON ter-zip.
 *
 * Pemakaian:
 *   DATABASE_URL="postgres://..." node scripts/backup.js
 *   # atau simpan DATABASE_URL pada file .env di root proyek
 *
 * Output: backups/backup-YYYYMMDD-HHMMSS.json (peserta, users tanpa hash
 * password, skor, meta, hasil+snapshot, instrumen, settings, audit, sesi
 * TIDAK di-backup karena bersifat sementara).
 */
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { neon } from "@neondatabase/serverless";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

function loadEnv() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = join(ROOT, ".env");
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, "utf8").split("\n")) {
      const m = line.match(/^\s*DATABASE_URL\s*=\s*"?([^"\n]+)"?\s*$/);
      if (m) return m[1].trim();
    }
  }
  return null;
}

const TABLES = [
  "settings", "users", "formasi", "peserta",
  "skill_materi", "skill_indikator", "wawancara_komponen",
  "skill_scores", "wawancara_scores", "assessment_meta",
  "results", "audit_log", "signatories",
];

async function main() {
  const url = loadEnv();
  if (!url) {
    console.error("ERROR: DATABASE_URL tidak ditemukan (env atau file .env).");
    process.exit(1);
  }
  const sql = neon(url);
  const dump = { generated_at: new Date().toISOString(), tables: {} };
  for (const t of TABLES) {
    const rows = await sql(
      // nama tabel berasal dari daftar tetap (bukan input pengguna) — aman
      `SELECT * FROM ${t}`
    );
    const safe = t === "users"
      ? rows.map(({ password_hash, ...rest }) => rest)
      : rows;
    dump.tables[t] = safe;
    console.log(`  ${t}: ${safe.length} baris`);
  }
  const dir = join(ROOT, "backups");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const out = join(dir, `backup-${stamp}.json`);
  writeFileSync(out, JSON.stringify(dump, null, 1));
  console.log("Backup tersimpan:", out);
}

main().catch((err) => {
  console.error("GAGAL:", err.message || err);
  process.exit(1);
});
