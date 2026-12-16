/** TEST - Adapter database. SATU-SATUNYA sumber data: Neon PostgreSQL.
 * Frontend tidak pernah melihat koneksi ini; hanya backend Worker yang memakai. */

import { neon } from "@neondatabase/serverless";

/**
 * Produksi: env.NEON_DATABASE_URL = connection string Neon (secret, via wrangler).
 * Menghasilkan { query(text, params), exec(text) }.
 */
export function makeNeonDb(connectionString) {
  if (!connectionString) {
    throw new Error("NEON_DATABASE_URL belum diset (wrangler secret put NEON_DATABASE_URL)");
  }
  const sql = neon(connectionString);
  return {
    async query(text, params = []) {
      const rows = await sql.query(text, params);
      return { rows };
    },
    async exec(text) {
      // Untuk DDL/migrasi: pecah per statement sederhana (Neon HTTP = 1 statement/request)
      for (const stmt of splitStatements(text)) {
        if (stmt) await sql.query(stmt, []);
      }
      return { rows: [] };
    },
  };
}

/** Pemisah statement sederhana untuk file .sql (tanda titik-koma di luar kutip). */
export function splitStatements(sqlText) {
  const out = [];
  let cur = "", inS = false, inD = false, inLine = false, inBlock = false;
  for (let i = 0; i < sqlText.length; i++) {
    const c = sqlText[i], n = sqlText[i + 1];
    if (inLine) { if (c === "\n") { inLine = false; cur += c; } continue; }
    if (inBlock) { if (c === "*" && n === "/") { inBlock = false; i++; } continue; }
    if (inS) { if (c === "'") inS = false; cur += c; continue; }
    if (inD) { if (c === '"') inD = false; cur += c; continue; }
    if (c === "'" && sqlText.slice(i - 1, i) !== "\\") { inS = true; cur += c; continue; }
    if (c === '"') { inD = true; cur += c; continue; }
    if (c === "-" && n === "-") { inLine = true; i++; continue; }
    if (c === "/" && n === "*") { inBlock = true; i++; continue; }
    if (c === ";") { out.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}
