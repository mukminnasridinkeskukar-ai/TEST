/**
 * TEST - Mock server Neon untuk pengembangan/pengujian LOKAL.
 *
 * Meniru wire format HTTP driver @neondatabase/serverless:
 *   POST /sql  dengan body JSON {"query": "...", "params": [...]}
 *   header: Neon-Connection-String (diabaikan di mock), Neon-Array-Mode
 *   response: {"fields":[{name,dataTypeID}], "rows":[{...}], "rowCount":N, "command":"SELECT"}
 *
 * Juga menyajikan folder frontend/ secara statis (index.html, style.css, app.js).
 * Database memakai pg-mem (in-memory) — data hilang saat server berhenti.
 *
 * Pakai:  npm run dev   →  http://localhost:8788
 * Frontend app.js otomatis memakai mock ini ketika CONFIG.NEON_URL === "dev".
 */
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { newDb } from "pg-mem";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const FRONTEND_DIR = join(ROOT, "frontend");
const PORT = Number(process.env.PORT || 8788);

// ── Database pg-mem ──
const mem = newDb({ autoCreateForeignKeyIndices: true });
const { Pool } = mem.adapters.createPg();
const pool = new Pool();

function splitStatements(sqlText) {
  const out = [];
  let cur = "", inSingle = false, inDollar = false, dollarTag = "";
  for (let i = 0; i < sqlText.length; i++) {
    const ch = sqlText[i], next = sqlText[i + 1];
    if (!inSingle && !inDollar && ch === "-" && next === "-") {
      while (i < sqlText.length && sqlText[i] !== "\n") i++;
      continue;
    }
    if (!inSingle && !inDollar && ch === "'") { inSingle = true; cur += ch; continue; }
    if (inSingle && ch === "'") { inSingle = false; cur += ch; continue; }
    if (!inSingle && !inDollar && ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sqlText.slice(i));
      if (m) { inDollar = true; dollarTag = m[0]; cur += m[0]; i += m[0].length - 1; continue; }
    }
    if (inDollar && sqlText.startsWith(dollarTag, i)) {
      inDollar = false; cur += dollarTag; i += dollarTag.length - 1; continue;
    }
    if (!inSingle && !inDollar && ch === ";") {
      const stmt = cur.trim(); if (stmt) out.push(stmt); cur = ""; continue;
    }
    cur += ch;
  }
  const rest = cur.replace(/--.*$/gm, "").trim();
  if (rest) out.push(rest);
  return out;
}

// pasang skema + seed
for (const file of ["schema.sql", "seed.sql"]) {
  const p = join(ROOT, "database", file);
  if (!existsSync(p)) continue;
  const sqlText = readFileSync(p, "utf8");
  for (const stmt of splitStatements(sqlText)) {
    try { await pool.query(stmt); } catch (e) { console.error(`[dev] ${file}:`, e.message); }
  }
}
console.log("[dev] Skema + seed terpasang di pg-mem (in-memory)");

// ─── Helper: eksekusi query + format response Neon ─────────────────────────
async function executeQuery(query, params) {
  const result = await pool.query(query, params || []);
  const fields = (result.fields || []).map((f) => ({ name: f.name, dataTypeID: f.dataTypeID || 25 }));
  return {
    fields,
    rows: result.rows || [],
    rowCount: typeof result.rowCount === "number" ? result.rowCount : (result.rows || []).length,
    command: result.command || (query.trim().split(/\s+/)[0].toUpperCase()),
  };
}

// ─── HTTP server ───────────────────────────────────────────────────────────
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".ico": "image/x-icon", ".woff2": "font/woff2",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    // ── Endpoint Neon /sql ──
    if (url.pathname === "/sql" && req.method === "POST") {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      let body;
      try { body = JSON.parse(bodyStr || "{}"); }
      catch { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ message: "Body JSON tidak valid" })); return; }
      try {
        const out = await executeQuery(body.query, body.params || []);
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(out));
      } catch (e) {
        // tiru error format Neon (400 dengan message)
        const msg = e.message || String(e);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: msg }));
        console.error("[dev] SQL error:", msg, "| query:", String(body.query).slice(0, 120));
      }
      return;
    }

    // ── Health check ──
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, mode: "dev-mock" }));
      return;
    }

    // ── Static frontend ──
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/" || pathname === "") pathname = "/index.html";
    // normalisasi path traversal
    const safe = pathname.replace(/\.\.+/g, "").replace(/^\/+/, "");
    const filePath = join(FRONTEND_DIR, safe);
    if (!filePath.startsWith(FRONTEND_DIR)) {
      res.writeHead(403); res.end("Forbidden"); return;
    }
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      // SPA fallback ke index.html untuk rute hash (semua rute pakai hash jadi ini jarang)
      if (existsSync(join(FRONTEND_DIR, "index.html"))) {
        const html = readFileSync(join(FRONTEND_DIR, "index.html"));
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("404 Not Found");
      return;
    }
    const ext = extname(filePath).toLowerCase();
    const noCache = [".html", ".js", ".mjs", ".css", ".json"].includes(ext);
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": noCache ? "no-store, must-revalidate" : "public, max-age=3600",
    });
    res.end(readFileSync(filePath));
  } catch (e) {
    console.error("[dev] server error:", e);
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Internal error" }));
  }
});

server.listen(PORT, () => {
  console.log(`[dev] TEST mock server: http://localhost:${PORT}`);
  console.log("[dev] Frontend: buka http://localhost:8788/  (app.js memakai mock otomatis)");
});
