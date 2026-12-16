/**
 * TEST - DEV SERVER (KHUSUS PENGEMBANGAN/PENGUJIAN LOKAL - BUKAN PRODUKSI).
 * Menjalankan handler API produksi (worker/src) di Node dengan database
 * pg-mem (in-memory) + menyajikan folder frontend secara statis.
 *
 * Produksi TETAP memakai Cloudflare Workers + Neon (lihat README.md).
 * Data di sini hilang saat proses berhenti — hanya untuk pengujian.
 *
 * Pakai:  npm run dev         → http://localhost:8788
 */
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { newDb } from "pg-mem";

import { handleApi } from "../worker/src/router.js";
import * as store from "../worker/src/store.js";
import { splitStatements } from "../worker/src/adapters/db.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const FRONTEND_DIR = join(ROOT, "frontend");
const PORT = Number(process.env.PORT || 8788);

// ── Database pg-mem (dev only) ──────────────────────────────────────────────
const mem = newDb({ autoCreateForeignKeyIndices: true });
const { Pool } = mem.adapters.createPg();
const pool = new Pool();

for (const file of ["schema.sql", "seed.sql"]) {
  const sqlText = readFileSync(join(ROOT, "database", file), "utf8");
  for (const stmt of splitStatements(sqlText)) {
    await pool.query(stmt);
  }
}
console.log("[dev] Skema + seed terpasang di pg-mem (in-memory)");

const env = {
  db: { query: (text, params) => pool.query(text, params) },
  store,
  BOOTSTRAP_TOKEN: process.env.BOOTSTRAP_TOKEN || "dev-bootstrap-token",
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || "http://localhost:8788,http://127.0.0.1:8788",
};

// ── HTTP server ─────────────────────────────────────────────────────────────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      // Konversi request Node → Request web API standar, jalankan handler produksi
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v) headers.set(k, Array.isArray(v) ? v.join(",") : String(v));
      }
      headers.set("host", `localhost:${PORT}`);
      const request = new Request(url.toString(), {
        method: req.method,
        headers,
        body: ["GET", "HEAD"].includes(req.method) ? undefined : bodyStr,
      });
      const response = await handleApi(request, env);
      const resHeaders = {};
      for (const [k, v] of response.headers) {
        if (k.toLowerCase() === "set-cookie") continue;
        resHeaders[k] = v;
      }
      // Set-Cookie bisa lebih dari satu — masukkan sebelum writeHead
      const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
      if (setCookies.length) resHeaders["Set-Cookie"] = setCookies;
      res.writeHead(response.status, resHeaders);
      const buf = Buffer.from(await response.arrayBuffer());
      res.end(buf);
      return;
    }

    // Statik frontend (SPA fallback ke index.html)
    let filePath = join(FRONTEND_DIR, decodeURIComponent(url.pathname));
    if (!filePath.startsWith(FRONTEND_DIR)) { res.writeHead(403); res.end(); return; }
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = join(FRONTEND_DIR, "index.html");
    }
    if (!existsSync(filePath)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Frontend belum ada. Lihat README (folder frontend/).");
      return;
    }
    const ext = extname(filePath);
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(readFileSync(filePath));
  } catch (err) {
    console.error("[dev] ERROR:", err);
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "DEV_SERVER_ERROR", message: String(err.message || err) }));
  }
});

server.listen(PORT, () => {
  console.log(`[dev] TEST dev server: http://localhost:${PORT}`);
  console.log(`[dev] Bootstrap superadmin: POST /api/bootstrap dengan token "${env.BOOTSTRAP_TOKEN}"`);
});
