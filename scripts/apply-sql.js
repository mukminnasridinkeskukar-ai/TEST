/**
 * TEST - Terapkan file SQL (skema/migrasi) ke database Neon produksi.
 *
 * Pemakaian:
 *   DATABASE_URL="postgres://..." node scripts/apply-sql.js database/schema.sql
 *   # atau simpan DATABASE_URL pada file .env di root proyek
 *
 * Catatan keamanan: connection string HANYA dibaca dari environment/.env,
 * tidak pernah ditulis ke log atau disimpan di frontend.
 */
import { readFileSync, existsSync } from "node:fs";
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

/** Pemecah pernyataan SQL sederhana (peka terhadap dollar-quoting $$). */
export function splitStatements(sqlText) {
  const out = [];
  let cur = "";
  let inSingle = false, inDollar = false, dollarTag = "";
  for (let i = 0; i < sqlText.length; i++) {
    const ch = sqlText[i], next = sqlText[i + 1];
    if (!inSingle && !inDollar && ch === "-" && next === "-") {
      while (i < sqlText.length && sqlText[i] !== "\n") i++;
      continue;
    }
    if (!inSingle && !inDollar && ch === "'" ) { inSingle = true; cur += ch; continue; }
    if (inSingle && ch === "'") { inSingle = false; cur += ch; continue; }
    if (!inSingle && !inDollar && ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sqlText.slice(i));
      if (m) { inDollar = true; dollarTag = m[0]; cur += m[0]; i += m[0].length - 1; continue; }
    }
    if (inDollar && sqlText.startsWith(dollarTag, i)) {
      inDollar = false; cur += dollarTag; i += dollarTag.length - 1; continue;
    }
    if (!inSingle && !inDollar && ch === ";" ) {
      const stmt = cur.trim();
      if (stmt) out.push(stmt);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const rest = cur.replace(/--.*$/gm, "").trim();
  if (rest) out.push(rest);
  return out;
}

async function main() {
  const file = process.argv[2] || join(ROOT, "database", "schema.sql");
  const url = loadEnv();
  if (!url) {
    console.error("ERROR: DATABASE_URL tidak ditemukan (env atau file .env).");
    process.exit(1);
  }
  if (!/^postgres(ql)?:\/\//.test(url)) {
    console.error("ERROR: DATABASE_URL tidak valid (harus postgres://...).");
    process.exit(1);
  }
  const sqlText = readFileSync(file, "utf8");
  const statements = splitStatements(sqlText);
  console.log(`Menerapkan ${statements.length} pernyataan dari ${file} …`);
  const sql = neon(url);
  let done = 0;
  for (const stmt of statements) {
    await sql.query(stmt);
    done++;
  }
  console.log(`OK: ${done} pernyataan diterapkan ke Neon.`);
}

main().catch((err) => {
  console.error("GAGAL:", err.message || err);
  process.exit(1);
});
