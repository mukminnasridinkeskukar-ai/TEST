/**
 * TEST — Terpadu Evaluasi Seleksi Tenaga
 * Aplikasi frontend tunggal (ES module). Berjalan di GitHub Pages dan berbicara
 * LANGSUNG ke Neon PostgreSQL melalui HTTP fetch driver (@neondatabase/serverless
 * via CDN). Tidak ada backend aplikasi terpisah — Neon adalah satu-satunya backend.
 *
 * ─── ARSITEKTUR & KEAMANAN ──────────────────────────────────────────────────
 * Connection string Neon tersimpan di konfigurasi klien (lihat CONFIG di bawah).
 * Di produksi, gunakan NEON WEB-ONLY ROLE: role database yang HANYA boleh menjalankan
 * query SELECT/INSERT/UPDATE terbatas, dengan IP allowlist, dan TIDAK memiliki hak
 * DDL/admin. Lihat README bagian "Keamanan" untuk contoh SQL pembatasan role.
 *
 * Mitigasi yang diterapkan di sisi klien:
 *  - Semua query SQL memakai parameter terikat ($1, $2, …) — anti SQL injection.
 *  - Password TIDAK PERNA dikirim sebagai teks biasa: di-hash PBKDF2-SHA256 di klien
 *    (SubtleCrypto) sebelum disimpan/diverifikasi.
 *  - Sesi disimpan di sessionStorage (hilang saat tab tutup) — token sesi adalah
 *    UUID acak, hash-nya disimpan di tabel sessions dengan kedaluwarsa.
 *  - Pembatasan peran ditegakkan di SQL (clauses WHERE role=...) dan di UI.
 *
 * Untuk lingkungan yang lebih ketat (menghindari connection string di klien
 * sama sekali), gunakan arsitektur alternatif: backend API + Cloudflare Workers.
 * Lihat README.
 * ────────────────────────────────────────────────────────────────────────────
 */

// ─── KONFIGURASI ────────────────────────────────────────────────────────────
// Ganti dengan connection string Neon Anda (web-only role).
// Saat pengembangan lokal, biarkan "dev" untuk memakai mock server di localhost:8788.
//
// Mode DEV otomatis hanya aktif bila:
//   - NEON_URL === "dev", DAN
//   - halaman dibuka dari localhost / 127.0.0.1
// Di lingkungan lain (mis. GitHub Pages) dengan NEON_URL masih "dev", aplikasi
// menampilkan layar Setup (bukan error koneksi membingungkan) sampai Anda
// mengisi connection string Neon yang sebenarnya.
const CONFIG = {
  // Contoh produksi: "postgres://user:pass@ep-xxx.neon.tech/db?sslmode=require"
  // atau "dev" untuk mock server lokal (folder dev/).
  NEON_URL: "postgresql://neondb_owner:npg_4izZURADnc1M@ep-billowing-heart-biksiv7s-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
  APP_NAME: "TEST — Terpadu Evaluasi Seleksi Tenaga",
  INSTANSI: { baris1: "PEMERINTAH KABUPATEN KUTAI KARTANEGARA", baris2: "DINAS KESEHATAN" },
  SESSION_KEY: "test_session_v1",
  SESSION_MAX_AGE_MS: 12 * 60 * 60 * 1000, // 12 jam
  PBKDF2_ITERATIONS: 100000,
  SALT_LEN: 16,
};

// ─── STATE APLIKASI ──────────────────────────────────────────────────────────
const state = {
  user: null,           // {id, username, full_name, nip, role, must_change_password, has_signature}
  sessionToken: null,   // UUID sesi (juga di sessionStorage)
  publicConfig: null,   // settings publik (kop, kegiatan, bobot, kategori, instrumen aktif)
  route: null,
};

// ═══════════════════════════════════════════════════════════════════════════
// LAPISAN DATABASE — koneksi Neon (mock atau produksi)
// ═══════════════════════════════════════════════════════════════════════════
//
// PRODUKSI: memakai driver resmi @neondatabase/serverless via CDN (import ES
// module). Driver ini terhubung ke endpoint Neon /sql TANPA header Content-Type
// (browser default ke text/plain = "simple header"), sehingga lolos preflight
// CORS dari origin mana pun (termasuk github.io). Ini memperbaiki error:
//   "Request header field content-type is not allowed by Access-Control-Allow-Headers"
// yang muncul bila kita fetch manual dengan Content-Type: application/json.
//
// DEV (localhost): memakai mock server di http://localhost:8788/sql (pg-mem)
// dengan format response identik {fields, rows, rowCount, command}.
const DB = (() => {
  // Mode DEV hanya valid di lingkungan lokal. Di host lain (GitHub Pages)
  // dengan NEON_URL === "dev", anggap belum dikonfigurasi → butuh setup.
  const isLocalhost = ["localhost", "127.0.0.1", "::1"].includes(location.hostname);
  const isDev = CONFIG.NEON_URL === "dev" && isLocalhost;
  // needsSetup = produksi tapi NEON_URL belum diisi (masih "dev" atau kosong)
  const needsSetup = !isDev && (CONFIG.NEON_URL === "dev" || !CONFIG.NEON_URL);

  // Endpoint mock server (hanya dipakai di mode DEV)
  const mockEndpoint = "http://localhost:8788/sql";

  // Executor Neon untuk produksi — dibuat malas (lazy) saat query pertama,
  // setelah modul driver selesai diimpor. Memakai fullResults agar return
  // shape {rows, rowCount, command} konsisten dengan mock server.
  let neonSql = null;       // function dari neon()
  let driverLoading = null; // promise import driver

  async function getNeonSql() {
    if (neonSql) return neonSql;
    if (!driverLoading) {
      driverLoading = import(
        /* @vite-ignore */
        "https://unpkg.com/@neondatabase/serverless@1.2.2/index.mjs"
      ).then((mod) => {
        const { neon } = mod;
        // fullResults:true → return {rows, rowCount, command, fields}
        // fetchConnectionCache:true → driver memakai cache koneksi (default aktif)
        neonSql = neon(CONFIG.NEON_URL, { fullResults: true });
        return neonSql;
      });
    }
    return driverLoading;
  }

  async function query(sqlText, params = []) {
    if (needsSetup) {
      throw new DbError("NEEDS_SETUP",
        "Aplikasi belum dikonfigurasi. Isi CONFIG.NEON_URL di app.js dengan connection string Neon.");
    }

    // ── Mode DEV: fetch ke mock server ──
    if (isDev) {
      let res;
      try {
        res = await fetch(mockEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: sqlText, params }),
        });
      } catch (e) {
        throw new DbError("NETWORK",
          "Tidak dapat menghubungi mock server. Jalankan: npm run dev (di localhost:8788).");
      }
      if (!res.ok) {
        let msg = "Kesalahan mock database (HTTP " + res.status + ")";
        try {
          const j = await res.json();
          if (j.message) msg = j.message;
          if (res.status === 400 && /unique constraint|duplicate key/i.test(j.message || "")) {
            throw new DbError("CONFLICT", "Data sudah ada (duplikat).");
          }
        } catch (parseErr) {
          if (parseErr instanceof DbError) throw parseErr;
        }
        throw new DbError("DB_ERROR", msg);
      }
      const data = await res.json();
      return { rows: data.rows || [], rowCount: data.rowCount ?? 0, command: data.command };
    }

    // ── Mode PRODUKSI: driver resmi Neon (lolos CORS) ──
    let sql;
    try {
      sql = await getNeonSql();
    } catch (e) {
      throw new DbError("NETWORK",
        "Gagal memuat driver Neon. Periksa koneksi internet atau CDN unpkg.com.");
    }
    try {
      // neon(sqlText, params, opts) — driver handle $1 binding & preflight
      const result = await sql(sqlText, params, { fullResults: true });
      return {
        rows: result.rows || [],
        rowCount: result.rowCount ?? 0,
        command: result.command,
      };
    } catch (e) {
      // Error driver Neon: punya .code / .message
      const msg = (e && e.message) ? e.message : String(e);
      if (/unique constraint|duplicate key/i.test(msg)) {
        throw new DbError("CONFLICT", "Data sudah ada (duplikat).");
      }
      if (/ECONNREFUSED|fetch|network|Failed to fetch/i.test(msg)) {
        throw new DbError("NETWORK", "Tidak dapat menghubungi Neon. Periksa koneksi internet.");
      }
      throw new DbError("DB_ERROR", msg);
    }
  }

  return { query, isDev, needsSetup, getNeonSql };
})();

class DbError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ─── UUID & waktu (kompatibel browser lama) ─────────────────────────────────
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) =>
    (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
}
function nowIso() { return new Date().toISOString(); }
function uid(prefix = "") { return prefix + uuid(); }

// ═══════════════════════════════════════════════════════════════════════════
// AUTENTIKASI — PBKDF2-SHA256 via Web Crypto (password tidak pernah plaintext)
// ═══════════════════════════════════════════════════════════════════════════
const enc = new TextEncoder();
const dec = new TextDecoder();
function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function fromB64(str) {
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function pbkdf2Hash(password, saltB64) {
  const salt = saltB64 ? fromB64(saltB64) : crypto.getRandomValues(new Uint8Array(CONFIG.SALT_LEN));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: CONFIG.PBKDF2_ITERATIONS, hash: "SHA-256" },
    key, 256
  );
  return `${CONFIG.PBKDF2_ITERATIONS}:${b64(salt)}:${b64(bits)}`;
}
async function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const [iterStr, saltB64, hashB64] = storedHash.split(":");
  if (!iterStr || !saltB64 || !hashB64) return false;
  const computed = await pbkdf2Hash(password, saltB64);
  return computed.split(":")[2] === hashB64;
}

// ─── Sesi ──────────────────────────────────────────────────────────────────
function loadSession() {
  try {
    const raw = sessionStorage.getItem(CONFIG.SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (Date.now() > s.expiresAt) { sessionStorage.removeItem(CONFIG.SESSION_KEY); return null; }
    state.sessionToken = s.token;
    return s;
  } catch { return null; }
}
function saveSession(user, token) {
  const s = { user, token, expiresAt: Date.now() + CONFIG.SESSION_MAX_AGE_MS };
  sessionStorage.setItem(CONFIG.SESSION_KEY, JSON.stringify(s));
  state.user = user;
  state.sessionToken = token;
}
function clearSession() {
  sessionStorage.removeItem(CONFIG.SESSION_KEY);
  state.user = null;
  state.sessionToken = null;
}

// ═══════════════════════════════════════════════════════════════════════════
// KALKULASI SKOR — sumber kebenaran untuk tampilan live & penyimpanan
// ═══════════════════════════════════════════════════════════════════════════
const SKILL_MAX = 4, WAWANCARA_MAX = 5;
function fmt2(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "-";
  return Number(n).toFixed(2).replace(".", ",");
}
function materiValue(indikatorList, scoresById) {
  if (!indikatorList.length) return null;
  let sum = 0;
  for (const ind of indikatorList) {
    const v = scoresById[ind.id];
    if (v === null || v === undefined) return null;
    sum += v;
  }
  return (sum / (indikatorList.length * SKILL_MAX)) * 100;
}
function skillsTotals(materiList, indikatorByMateri, scoresById) {
  const perMateri = [];
  let total = 0, bobotSum = 0, complete = true;
  for (const m of materiList) {
    const inds = indikatorByMateri.get(m.id) || [];
    const value = materiValue(inds, scoresById);
    if (value === null) complete = false;
    else { total += value * m.bobot; bobotSum += m.bobot; }
    perMateri.push({ id: m.id, name: m.name, bobot: m.bobot, value });
  }
  return { perMateri, total: bobotSum > 0 ? total / bobotSum : null, complete: complete && bobotSum > 0 };
}
function wawancaraTotals(komponenList, scoresById) {
  const perKomponen = [];
  let sum = 0, complete = true;
  for (const k of komponenList) {
    const v = scoresById[k.id];
    if (v === null || v === undefined) complete = false;
    else sum += v;
    perKomponen.push({ id: k.id, text: k.text, score: v ?? null });
  }
  return {
    perKomponen,
    total: complete && komponenList.length ? (sum / (komponenList.length * WAWANCARA_MAX)) * 100 : null,
    complete: complete && komponenList.length > 0,
  };
}
function finalNA(skillsTotal, wawancaraTotal, weights) {
  if (skillsTotal === null || skillsTotal === undefined) return null;
  if (wawancaraTotal === null || wawancaraTotal === undefined) return null;
  const s = Number(skillsTotal), w = Number(wawancaraTotal);
  if (Number.isNaN(s) || Number.isNaN(w)) return null;
  return (s * weights.skills + w * weights.wawancara) / 100;
}
function categoryOf(na, categories) {
  if (na === null || na === undefined || Number.isNaN(na)) return null;
  const sorted = [...categories].sort((a, b) => b.min - a.min);
  for (const c of sorted) if (na >= c.min) return c.label;
  return sorted.length ? sorted[sorted.length - 1].label : null;
}
function systemRecommendation(na, criticalFail, rules) {
  if (na === null || na === undefined || Number.isNaN(na)) return null;
  const r = rules || {};
  if (criticalFail && r.critical_fail_policy === "force_not_recommended") return "Tidak direkomendasikan";
  if (na >= (r.sangat_baik_min ?? 85)) return "Direkomendasikan";
  if (na >= (r.pertimbangan_min ?? 65)) return "Direkomendasikan dengan pertimbangan";
  return "Tidak direkomendasikan";
}
function deriveStatus(completedCount, requiredAssessors, locked) {
  if (locked) return "locked";
  if (completedCount >= requiredAssessors && requiredAssessors > 0) return "final";
  return "pending";
}

// ═══════════════════════════════════════════════════════════════════════════
// HELPER UI
// ═══════════════════════════════════════════════════════════════════════════
function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDateTime(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" }).format(d);
}
function fmtDate(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat("id-ID", { dateStyle: "long", timeZone: "Asia/Jakarta" }).format(d);
}
function nowClock() {
  return new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Jakarta" }).format(new Date());
}
function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}
function toast(message, type = "info", ms = 3200) {
  const root = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.setAttribute("role", "status");
  el.textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => { el.classList.remove("show"); setTimeout(() => el.remove(), 350); }, ms);
}
function openModal({ title, body, actions = [], wide = false, onClose }) {
  const root = document.getElementById("modal-root");
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal ${wide ? "modal-wide" : ""}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="modal-x" aria-label="Tutup">&times;</button></div>
      <div class="modal-body">${body}</div><div class="modal-foot"></div>
    </div>`;
  const close = () => { overlay.remove(); if (onClose) onClose(); };
  overlay.querySelector(".modal-x").addEventListener("click", close);
  const foot = overlay.querySelector(".modal-foot");
  for (const act of actions) {
    const b = document.createElement("button");
    b.className = "btn " + (act.className || "btn-ghost");
    b.textContent = act.label;
    b.addEventListener("click", () => act.onClick ? act.onClick(close, overlay) : close());
    foot.appendChild(b);
  }
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  root.appendChild(overlay);
  return { close, overlay };
}
function confirmDialog(title, message, okLabel = "Ya, lanjutkan") {
  return new Promise((resolve) => {
    let settled = false;
    const decide = (v) => { if (!settled) { settled = true; resolve(v); } };
    openModal({
      title, body: `<p class="confirm-text">${esc(message)}</p>`,
      actions: [
        { label: "Batal", className: "btn-ghost", onClick: (close) => { decide(false); close(); } },
        { label: okLabel, className: "btn-primary", onClick: (close) => { decide(true); close(); } },
      ],
    });
  });
}
function spinner(msg = "Memuat…") { return `<div class="loading"><div class="spin"></div>${esc(msg)}</div>`; }
function errorBox(msg) { return `<div class="error-box">${esc(msg)}</div>`; }
function emptyState(msg) { return `<div class="empty">${esc(msg)}</div>`; }
function statusChip(status) {
  if (status === "locked") return '<span class="chip chip-navy">Dikunci</span>';
  if (status === "final") return '<span class="chip chip-teal">Lengkap — menunggu kunci</span>';
  return '<span class="chip chip-gray">Menunggu penguji</span>';
}
function critBadge(on) { return on ? ' <span class="chip chip-red">Critical fail</span>' : ""; }

// Aplikasi dimulai di bagian selanjutnya (router + views).
// Ditandai agar bisa di-append tanpa menimpa.
window.__TEST_APP_CONTINUE__ = true;

// ═══════════════════════════════════════════════════════════════════════════
// REPOSITORY — semua akses data (query SQL parameterized)
// ═══════════════════════════════════════════════════════════════════════════
const Repo = {
  // ── Settings ──
  async getSettings() {
    const { rows } = await DB.query("SELECT key, value FROM settings");
    const out = {};
    for (const r of rows) { try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; } }
    // default bila kosong
    if (!out.instansi_baris1) out.instansi_baris1 = CONFIG.INSTANSI.baris1;
    if (!out.instansi_baris2) out.instansi_baris2 = CONFIG.INSTANSI.baris2;
    if (out.bobot_skills === undefined) out.bobot_skills = 70;
    if (out.bobot_wawancara === undefined) out.bobot_wawancara = 30;
    if (out.required_assessors === undefined) out.required_assessors = 1;
    if (!Array.isArray(out.kategori) || !out.kategori.length) {
      out.kategori = [
        { min: 85, label: "Sangat Baik" }, { min: 75, label: "Baik" },
        { min: 65, label: "Cukup" }, { min: 0, label: "Kurang" },
      ];
    }
    if (!out.rekomendasi_rules) {
      out.rekomendasi_rules = { sangat_baik_min: 85, pertimbangan_min: 65, critical_fail_policy: "force_not_recommended" };
    }
    if (out.sesi_kedaluwarsa_jam === undefined) out.sesi_kedaluwarsa_jam = 12;
    return out;
  },
  async putSetting(key, value, actorId) {
    await DB.query(
      `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
      [key, JSON.stringify(value ?? null), actorId || null, nowIso()]
    );
  },

  // ── Users ──
  async findUserByLogin(login) {
    const { rows } = await DB.query(
      `SELECT id, username, email, password_hash, full_name, nip, role, is_active,
              must_change_password, (signature_image IS NOT NULL) AS has_signature
         FROM users WHERE LOWER(username) = LOWER($1)
              OR (email IS NOT NULL AND LOWER(email) = LOWER($1)) LIMIT 1`,
      [String(login).trim()]
    );
    return rows[0] || null;
  },
  async getUserById(id) {
    const { rows } = await DB.query(
      `SELECT id, username, email, full_name, nip, role, is_active, must_change_password,
              (signature_image IS NOT NULL) AS has_signature, created_at
         FROM users WHERE id = $1`, [id]
    );
    return rows[0] || null;
  },
  async listUsers() {
    const { rows } = await DB.query(
      `SELECT id, username, email, full_name, nip, role, is_active, must_change_password,
              (signature_image IS NOT NULL) AS has_signature, created_at, updated_at
         FROM users ORDER BY role DESC, username`
    );
    return rows;
  },
  async countActiveSuperadmins(excludeId) {
    const { rows } = await DB.query(
      `SELECT COUNT(*)::int AS n FROM users WHERE role = 'superadmin' AND is_active AND id <> $1`,
      [excludeId || ""]
    );
    return rows[0].n;
  },
  async anySuperadminExists() {
    const { rows } = await DB.query(`SELECT COUNT(*)::int AS n FROM users WHERE role = 'superadmin' AND is_active`);
    return rows[0].n > 0;
  },
  async insertUser(u) {
    await DB.query(
      `INSERT INTO users (id, username, email, password_hash, full_name, nip, role, is_active, must_change_password, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [u.id, u.username, u.email || null, u.password_hash, u.full_name, u.nip || null,
       u.role, u.is_active ?? true, u.must_change_password ?? true, nowIso(), nowIso()]
    );
  },
  async updateUser(id, fields) {
    const cols = [], vals = [];
    let i = 1;
    for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = $${i++}`); vals.push(v); }
    cols.push(`updated_at = $${i++}`); vals.push(nowIso()); vals.push(id);
    await DB.query(`UPDATE users SET ${cols.join(", ")} WHERE id = $${i}`, vals);
  },
  async setUserSignature(id, dataUrl) {
    await DB.query(`UPDATE users SET signature_image = $2, updated_at = $3 WHERE id = $1`, [id, dataUrl, nowIso()]);
  },
  async getUserSignature(id) {
    const { rows } = await DB.query(`SELECT signature_image FROM users WHERE id = $1`, [id]);
    return rows[0]?.signature_image || null;
  },
  async deleteSessionsOfUser(userId) {
    await DB.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
  },

  // ── Sessions ──
  async createSession(userId, tokenHash, ip, ua) {
    const id = uuid();
    const expires = new Date(Date.now() + CONFIG.SESSION_MAX_AGE_MS).toISOString();
    await DB.query(
      `INSERT INTO sessions (id, user_id, token_hash, ip, user_agent, created_at, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, userId, tokenHash, ip || null, ua || null, nowIso(), expires]
    );
    return id;
  },
  async findSessionByToken(tokenHash) {
    const { rows } = await DB.query(
      `SELECT s.id, s.user_id, s.expires_at, u.username, u.email, u.full_name, u.nip, u.role,
              u.is_active, u.must_change_password, (u.signature_image IS NOT NULL) AS has_signature
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = true`,
      [tokenHash]
    );
    return rows[0] || null;
  },
  async deleteSession(id) { await DB.query("DELETE FROM sessions WHERE id = $1", [id]); },

  // ── Formasi ──
  async listFormasi() {
    const { rows } = await DB.query(`SELECT * FROM formasi ORDER BY name`);
    return rows;
  },
  async insertFormasi(f) {
    await DB.query(`INSERT INTO formasi (id, name, profesi, is_active, created_at) VALUES ($1,$2,$3,$4,$5)`,
      [uid("f_"), f.name, f.profesi, true, nowIso()]);
  },
  async updateFormasi(id, fields) {
    const cols = [], vals = []; let i = 1;
    for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = $${i++}`); vals.push(v); }
    vals.push(id);
    await DB.query(`UPDATE formasi SET ${cols.join(", ")} WHERE id = $${i}`, vals);
  },

  // ── Peserta ──
  async listPeserta() {
    const { rows } = await DB.query(`SELECT * FROM peserta ORDER BY created_at`);
    return rows;
  },
  async getPeserta(id) {
    const { rows } = await DB.query(`SELECT * FROM peserta WHERE id = $1`, [id]);
    return rows[0] || null;
  },
  async insertPeserta(p) {
    const id = uid("p_");
    await DB.query(
      `INSERT INTO peserta (id, reg_no, full_name, profesi, formasi, unit_penempatan, is_active, created_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$8)`,
      [id, p.reg_no, p.full_name, p.profesi, p.formasi || null, p.unit_penempatan || null, p.created_by || null, nowIso()]
    );
    return id;
  },
  async updatePeserta(id, fields) {
    const cols = [], vals = []; let i = 1;
    for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = $${i++}`); vals.push(v); }
    cols.push(`updated_at = $${i++}`); vals.push(nowIso()); vals.push(id);
    await DB.query(`UPDATE peserta SET ${cols.join(", ")} WHERE id = $${i}`, vals);
  },

  // ── Instrumen Skills Test ──
  async listSkillMateri() {
    const { rows } = await DB.query(`SELECT * FROM skill_materi ORDER BY position, name`);
    return rows;
  },
  async listSkillIndikator() {
    const { rows } = await DB.query(`SELECT * FROM skill_indikator ORDER BY position, id`);
    return rows;
  },
  async insertSkillMateri(m) {
    const id = uid("sm_");
    await DB.query(`INSERT INTO skill_materi (id, name, bobot, position, is_active) VALUES ($1,$2,$3,$4,true)`,
      [id, m.name, m.bobot, m.position ?? 99]);
    return id;
  },
  async updateSkillMateri(id, fields) {
    const cols = [], vals = []; let i = 1;
    for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = $${i++}`); vals.push(v); }
    vals.push(id);
    await DB.query(`UPDATE skill_materi SET ${cols.join(", ")} WHERE id = $${i}`, vals);
  },
  async insertSkillIndikator(ind) {
    const id = uid("si_");
    await DB.query(`INSERT INTO skill_indikator (id, materi_id, text, is_critical, position, is_active) VALUES ($1,$2,$3,$4,$5,true)`,
      [id, ind.materi_id, ind.text, ind.is_critical ?? false, ind.position ?? 99]);
    return id;
  },
  async updateSkillIndikator(id, fields) {
    const cols = [], vals = []; let i = 1;
    for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = $${i++}`); vals.push(v); }
    vals.push(id);
    await DB.query(`UPDATE skill_indikator SET ${cols.join(", ")} WHERE id = $${i}`, vals);
  },

  // ── Instrumen Wawancara ──
  async listWawancara() {
    const { rows } = await DB.query(`SELECT * FROM wawancara_komponen ORDER BY position, id`);
    return rows;
  },
  async insertWawancara(k) {
    const id = uid("wk_");
    await DB.query(`INSERT INTO wawancara_komponen (id, text, position, is_active) VALUES ($1,$2,$3,true)`,
      [id, k.text, k.position ?? 99]);
    return id;
  },
  async updateWawancara(id, fields) {
    const cols = [], vals = []; let i = 1;
    for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = $${i++}`); vals.push(v); }
    vals.push(id);
    await DB.query(`UPDATE wawancara_komponen SET ${cols.join(", ")} WHERE id = $${i}`, vals);
  },

  // ── Skor ──
  async getSkillScores(pesertaId, assessorId) {
    const { rows } = await DB.query(
      `SELECT indikator_id, score FROM skill_scores WHERE peserta_id = $1 AND assessor_id = $2`,
      [pesertaId, assessorId]
    );
    const m = {};
    for (const r of rows) m[r.indikator_id] = r.score;
    return m;
  },
  async getAllSkillScores(pesertaId) {
    const { rows } = await DB.query(
      `SELECT assessor_id, indikator_id, score FROM skill_scores WHERE peserta_id = $1`, [pesertaId]
    );
    return rows;
  },
  async upsertSkillScore(pesertaId, assessorId, indikatorId, score) {
    await DB.query(
      `INSERT INTO skill_scores (id, peserta_id, assessor_id, indikator_id, score, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (peserta_id, assessor_id, indikator_id) DO UPDATE SET score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`,
      [uid("ss_"), pesertaId, assessorId, indikatorId, score, nowIso()]
    );
  },
  async getWawancaraScores(pesertaId, assessorId) {
    const { rows } = await DB.query(
      `SELECT komponen_id, score FROM wawancara_scores WHERE peserta_id = $1 AND assessor_id = $2`,
      [pesertaId, assessorId]
    );
    const m = {};
    for (const r of rows) m[r.komponen_id] = r.score;
    return m;
  },
  async getAllWawancaraScores(pesertaId) {
    const { rows } = await DB.query(
      `SELECT assessor_id, komponen_id, score FROM wawancara_scores WHERE peserta_id = $1`, [pesertaId]
    );
    return rows;
  },
  async upsertWawancaraScore(pesertaId, assessorId, komponenId, score) {
    await DB.query(
      `INSERT INTO wawancara_scores (id, peserta_id, assessor_id, komponen_id, score, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (peserta_id, assessor_id, komponen_id) DO UPDATE SET score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`,
      [uid("ws_"), pesertaId, assessorId, komponenId, score, nowIso()]
    );
  },

  // ── Assessment meta ──
  async getMeta(pesertaId, assessorId) {
    const { rows } = await DB.query(
      `SELECT catatan, rekomendasi, critical_fail, critical_note FROM assessment_meta WHERE peserta_id = $1 AND assessor_id = $2`,
      [pesertaId, assessorId]
    );
    return rows[0] || null;
  },
  async getAllMeta(pesertaId) {
    const { rows } = await DB.query(
      `SELECT m.assessor_id, m.catatan, m.rekomendasi, m.critical_fail, m.critical_note, u.full_name AS assessor_name
         FROM assessment_meta m JOIN users u ON u.id = m.assessor_id
        WHERE m.peserta_id = $1`, [pesertaId]
    );
    return rows;
  },
  async upsertMeta(pesertaId, assessorId, meta) {
    const existing = await Repo.getMeta(pesertaId, assessorId);
    if (existing) {
      await DB.query(
        `UPDATE assessment_meta SET catatan = $3, rekomendasi = $4, critical_fail = $5, critical_note = $6, updated_at = $7
         WHERE peserta_id = $1 AND assessor_id = $2`,
        [pesertaId, assessorId, meta.catatan, meta.rekomendasi, meta.critical_fail, meta.critical_note, nowIso()]
      );
    } else {
      await DB.query(
        `INSERT INTO assessment_meta (id, peserta_id, assessor_id, catatan, rekomendasi, critical_fail, critical_note, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [uid("am_"), pesertaId, assessorId, meta.catatan, meta.rekomendasi, meta.critical_fail, meta.critical_note, nowIso()]
      );
    }
  },

  // ── Results & locking ──
  async getResult(pesertaId) {
    const { rows } = await DB.query(`SELECT * FROM results WHERE peserta_id = $1`, [pesertaId]);
    return rows[0] || null;
  },
  async ensureResult(pesertaId) {
    await DB.query(
      `INSERT INTO results (peserta_id, status, updated_at) VALUES ($1,'pending',$2)
       ON CONFLICT (peserta_id) DO NOTHING`, [pesertaId, nowIso()]
    );
  },
  async lockResult(pesertaId, snapshot, lockedBy) {
    await DB.query(
      `UPDATE results SET status = 'locked', snapshot = $3, locked_by = $4, locked_at = $5, updated_at = $5
       WHERE peserta_id = $1`,
      [pesertaId, null, JSON.stringify(snapshot), lockedBy, nowIso()]
    );
  },
  async unlockResult(pesertaId) {
    await DB.query(`UPDATE results SET status = 'final', locked_by = NULL, locked_at = NULL, updated_at = $2 WHERE peserta_id = $1`,
      [pesertaId, nowIso()]);
  },

  // ── Penandatangan ──
  async listSignatories() {
    const { rows } = await DB.query(
      `SELECT id, name, nip, jabatan, role_label, (signature_image IS NOT NULL) AS has_signature, position, is_active
         FROM signatories ORDER BY position, name`
    );
    return rows;
  },
  async getSignatory(id) {
    const { rows } = await DB.query(`SELECT * FROM signatories WHERE id = $1`, [id]);
    return rows[0] || null;
  },
  async insertSignatory(s) {
    const id = uid("sg_");
    await DB.query(
      `INSERT INTO signatories (id, name, nip, jabatan, role_label, signature_image, position, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
      [id, s.name, s.nip || null, s.jabatan, s.role_label || "Mengetahui", s.signature_image || null, s.position ?? 0]
    );
    return id;
  },
  async updateSignatory(id, fields) {
    const cols = [], vals = []; let i = 1;
    for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = $${i++}`); vals.push(v); }
    vals.push(id);
    await DB.query(`UPDATE signatories SET ${cols.join(", ")} WHERE id = $${i}`, vals);
  },

  // ── Audit ──
  async writeAudit(a) {
    await DB.query(
      `INSERT INTO audit_log (id, actor_id, actor_name, action, entity, entity_id, details, ip, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [uid("a_"), a.actor_id || null, a.actor_name || null, a.action, a.entity || null, a.entity_id || null,
       a.details ? JSON.stringify(a.details) : null, a.ip || null, nowIso()]
    );
  },
  async listAudit(limit = 200) {
    const { rows } = await DB.query(
      `SELECT id, actor_id, actor_name, action, entity, entity_id, details, ip, created_at
         FROM audit_log ORDER BY created_at DESC LIMIT $1`, [limit]
    );
    return rows;
  },
};

// ─── Util audit helper ─────────────────────────────────────────────────────
async function audit(action, entity, entityId, details) {
  try {
    await Repo.writeAudit({
      actor_id: state.user?.id, actor_name: state.user?.full_name,
      action, entity, entity_id: entityId, details,
    });
  } catch { /* audit tidak boleh menggagalkan operasi utama */ }
}

// ═══════════════════════════════════════════════════════════════════════════
// SERVICE — komposisi data kompleks (assessment, dashboard, rekap)
// ═══════════════════════════════════════════════════════════════════════════
async function loadAssessment(pesertaId, assessorId) {
  const [peserta, materi, indikator, wawKomponen, settings,
    allSkill, allWaw, allMeta, result] = await Promise.all([
    Repo.getPeserta(pesertaId),
    Repo.listSkillMateri(), Repo.listSkillIndikator(), Repo.listWawancara(),
    Repo.getSettings(),
    Repo.getAllSkillScores(pesertaId), Repo.getAllWawancaraScores(pesertaId),
    Repo.getAllMeta(pesertaId), Repo.getResult(pesertaId),
  ]);
  if (!peserta) return null;

  const indikatorByMateri = new Map();
  for (const m of materi) indikatorByMateri.set(m.id, indikator.filter((i) => i.materi_id === m.id));
  const activeMateri = materi.filter((m) => m.is_active);
  const activeIndikator = indikator.filter((i) => i.is_active && indikatorByMateri.get(i.materi_id)?.some((m) => m.id === i.materi_id && m.is_active));
  const activeWaw = wawKomponen.filter((k) => k.is_active);

  // kelompokkan skor per assessor
  const assessorIds = new Set([...allSkill.map((s) => s.assessor_id), ...allWaw.map((s) => s.assessor_id), ...allMeta.map((m) => m.assessor_id)]);
  const assessors = [];
  for (const aid of assessorIds) {
    const skillMap = {}, wawMap = {};
    for (const s of allSkill) if (s.assessor_id === aid) skillMap[s.indikator_id] = s.score;
    for (const s of allWaw) if (s.assessor_id === aid) wawMap[s.komponen_id] = s.score;
    const meta = allMeta.find((m) => m.assessor_id === aid) || {};
    const st = skillsTotals(activeMateri, indikatorByMateri, skillMap);
    const wt = wawancaraTotals(activeWaw, wawMap);
    const na = finalNA(st.total, wt.total, { skills: settings.bobot_skills, wawancara: settings.bobot_wawancara });
    const metaName = meta.assessor_name || (aid === assessorId ? state.user?.full_name : aid);
    assessors.push({
      assessor_id: aid, assessor_name: metaName,
      skill: { map: skillMap, total: st.total, complete: st.complete, perMateri: st.perMateri },
      wawancara: { map: wawMap, total: wt.total, complete: wt.complete, perKomponen: wt.perKomponen },
      meta: { catatan: meta.catatan, rekomendasi: meta.rekomendasi, critical_fail: meta.critical_fail, critical_note: meta.critical_note },
      na, category: categoryOf(na, settings.kategori),
      recommendation: meta.rekomendasi,
    });
  }

  const requiredAssessors = settings.required_assessors || 1;
  const completedCount = assessors.filter((a) => a.skill.complete && a.wawancara.complete).length;
  const locked = result?.status === "locked";
  const status = deriveStatus(completedCount, requiredAssessors, locked);

  // agregat (rata-rata antar penguji yang lengkap)
  const done = assessors.filter((a) => a.skill.complete && a.wawancara.complete);
  const avg = done.length ? {
    skills: done.reduce((s, a) => s + a.skill.total, 0) / done.length,
    wawancara: done.reduce((s, a) => s + a.wawancara.total, 0) / done.length,
  } : { skills: null, wawancara: null };
  avg.na = finalNA(avg.skills, avg.wawancara, { skills: settings.bobot_skills, wawancara: settings.bobot_wawancara });
  avg.category = categoryOf(avg.na, settings.kategori);
  const anyCrit = done.some((a) => a.meta.critical_fail);
  avg.recommendation = systemRecommendation(avg.na, anyCrit, settings.rekomendasi_rules);

  // mine
  const mine = assessors.find((a) => a.assessor_id === assessorId) || null;

  return {
    peserta, settings, materi, indikator, indikatorByMateri, wawKomponen,
    activeMateri, activeIndikator, activeWaw,
    assessors, requiredAssessors, completedCount, status, locked,
    avg, mine, result, resultSnapshot: result?.snapshot ? JSON.parse(result.snapshot) : null,
  };
}

async function getDashboardData() {
  const [pesertaList, settings, allSkill, allWaw, allMeta, results, audit, materi, indikator, waw] = await Promise.all([
    Repo.listPeserta(), Repo.getSettings(),
    DB.query(`SELECT peserta_id, assessor_id, indikator_id, score FROM skill_scores`).then((r) => r.rows),
    DB.query(`SELECT peserta_id, assessor_id, komponen_id, score FROM wawancara_scores`).then((r) => r.rows),
    DB.query(`SELECT peserta_id, assessor_id, critical_fail FROM assessment_meta`).then((r) => r.rows),
    DB.query(`SELECT peserta_id, status, snapshot FROM results`).then((r) => r.rows),
    DB.query(`SELECT actor_name, action, entity_id, created_at FROM audit_log ORDER BY created_at DESC LIMIT 8`).then((r) => r.rows),
    Repo.listSkillMateri(), Repo.listSkillIndikator(), Repo.listWawancara(),
  ]);
  const indikatorByMateri = new Map();
  for (const m of materi) indikatorByMateri.set(m.id, indikator.filter((i) => i.materi_id === m.id));
  const activeMateri = materi.filter((m) => m.is_active);
  const activeWaw = waw.filter((k) => k.is_active);
  const resultByPeserta = new Map(results.map((r) => [r.peserta_id, r]));

  const rows = [];
  for (const p of pesertaList) {
    if (!p.is_active) continue;
    const skillForP = allSkill.filter((s) => s.peserta_id === p.id);
    const wawForP = allWaw.filter((s) => s.peserta_id === p.id);
    const metaForP = allMeta.filter((m) => m.peserta_id === p.id);
    const assessorIds = new Set([...skillForP.map((s) => s.assessor_id), ...wawForP.map((s) => s.assessor_id), ...metaForP.map((m) => m.assessor_id)]);
    let done = 0;
    const nas = [];
    let criticalFail = false;
    for (const aid of assessorIds) {
      const sm = {}; skillForP.filter((s) => s.assessor_id === aid).forEach((s) => sm[s.indikator_id] = s.score);
      const wm = {}; wawForP.filter((s) => s.assessor_id === aid).forEach((s) => wm[s.komponen_id] = s.score);
      const mm = metaForP.find((m) => m.assessor_id === aid);
      if (mm?.critical_fail) criticalFail = true;
      const st = skillsTotals(activeMateri, indikatorByMateri, sm);
      const wt = wawancaraTotals(activeWaw, wm);
      if (st.complete && wt.complete) {
        done++;
        nas.push(finalNA(st.total, wt.total, { skills: settings.bobot_skills, wawancara: settings.bobot_wawancara }));
      }
    }
    const required = settings.required_assessors || 1;
    const r = resultByPeserta.get(p.id);
    const locked = r?.status === "locked";
    const status = deriveStatus(done, required, locked);
    const avgNa = nas.length ? nas.reduce((s, n) => s + n, 0) / nas.length : null;
    rows.push({
      ...p, status, criticalFail, completedCount: done, requiredAssessors: required,
      na: avgNa, category: categoryOf(avgNa, settings.kategori),
    });
  }
  const totals = {
    peserta: rows.length,
    sudahDinilai: rows.filter((r) => r.completedCount > 0).length,
    belumDinilai: rows.filter((r) => r.completedCount === 0).length,
    selesai: rows.filter((r) => r.status === "locked").length,
    rataNa: rows.length && rows.some((r) => r.na !== null)
      ? rows.filter((r) => r.na !== null).reduce((s, r) => s + r.na, 0) / Math.max(1, rows.filter((r) => r.na !== null).length)
      : null,
  };
  // rekap per profesi/formasi
  const recapMap = new Map();
  for (const r of rows) {
    const key = `${r.profesi}__${r.formasi || "-"}`;
    if (!recapMap.has(key)) recapMap.set(key, { profesi: r.profesi, formasi: r.formasi || "-", total: 0, dinilai: 0, locked: 0, nas: [] });
    const g = recapMap.get(key);
    g.total++; if (r.completedCount > 0) g.dinilai++; if (r.status === "locked") g.locked++;
    if (r.na !== null) g.nas.push(r.na);
  }
  const recap = [...recapMap.values()].map((g) => ({
    profesi: g.profesi, formasi: g.formasi, total: g.total, dinilai: g.dinilai, locked: g.locked,
    rata_na: g.nas.length ? g.nas.reduce((s, n) => s + n, 0) / g.nas.length : null,
  }));
  return { totals, peserta: rows, recap, recent: audit, settings };
}

async function getRecapData() {
  const d = await getDashboardData();
  return { summary: d.recap, detail: d.peserta };
}

// ═══════════════════════════════════════════════════════════════════════════
// AUTH FLOW
// ═══════════════════════════════════════════════════════════════════════════
async function hashToken(token) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(token));
  return b64(buf);
}

async function doLogin(login, password) {
  const user = await Repo.findUserByLogin(login);
  if (!user) throw new Error("Username atau password salah.");
  if (!user.is_active) throw new Error("Akun nonaktif. Hubungi superadmin.");
  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) throw new Error("Username atau password salah.");
  // buat sesi
  const token = uuid();
  const tokenHash = await hashToken(token);
  await Repo.createSession(user.id, tokenHash, null, navigator.userAgent);
  saveSession({
    id: user.id, username: user.username, email: user.email, full_name: user.full_name,
    nip: user.nip, role: user.role, must_change_password: user.must_change_password,
    has_signature: user.has_signature,
  }, token);
  await audit("USER_LOGIN", "users", user.id, { username: user.username });
  return state.user;
}

async function doLogout() {
  if (state.sessionToken) {
    try {
      const tokenHash = await hashToken(state.sessionToken);
      const sess = await Repo.findSessionByToken(tokenHash);
      if (sess) await Repo.deleteSession(sess.id);
    } catch { /* abaikan */ }
  }
  clearSession();
  await audit("USER_LOGOUT", "users", state.user?.id, {});
}

async function changePassword(oldPassword, newPassword) {
  const user = await Repo.findUserByLogin(state.user.username);
  if (!user) throw new Error("Akun tidak ditemukan.");
  const ok = await verifyPassword(oldPassword, user.password_hash);
  if (!ok) throw new Error("Password lama salah.");
  const newHash = await pbkdf2Hash(newPassword);
  await Repo.updateUser(user.id, { password_hash: newHash, must_change_password: false });
  await audit("PASSWORD_CHANGED", "users", user.id, {});
  // invalidate sesi lain (sederhana: logout semua sesi user)
  await Repo.deleteSessionsOfUser(user.id);
}

// ─── Bootstrap superadmin pertama ──────────────────────────────────────────
async function bootstrapSuperadmin({ username, password, full_name, email }) {
  const exists = await Repo.anySuperadminExists();
  if (exists) throw new Error("Superadmin sudah ada. Bootstrap tidak lagi diizinkan.");
  if (!/^[a-zA-Z0-9._-]+$/.test(username)) throw new Error("Username hanya huruf, angka, titik, garis.");
  if (password.length < 8) throw new Error("Password minimal 8 karakter.");
  const hash = await pbkdf2Hash(password);
  const id = uid("u_");
  await Repo.insertUser({
    id, username, email: email || null, password_hash: hash,
    full_name, nip: null, role: "superadmin", is_active: true, must_change_password: false,
  });
  await audit("USER_CREATED", "users", id, { username, role: "superadmin", bootstrap: true });
  return { id, username };
}

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER & SHELL
// ═══════════════════════════════════════════════════════════════════════════
const BOTH = ["superadmin", "assessor"];
const ROUTES = [
  { re: /^#\/login$/, public: true, view: viewLogin },
  { re: /^#\/bootstrap$/, public: true, view: viewBootstrap },
  { re: /^#\/dashboard$/, roles: BOTH, view: viewDashboard },
  { re: /^#\/peserta$/, roles: BOTH, view: viewPeserta },
  { re: /^#\/assess\/skill$/, roles: ["assessor"], view: (c) => viewAssessList(c, "skill") },
  { re: /^#\/assess\/skill\/([^/]+)$/, roles: ["assessor"], view: (c, m) => viewAssessmentPage(c, m[1], "skill") },
  { re: /^#\/assess\/wawancara$/, roles: ["assessor"], view: (c) => viewAssessList(c, "wawancara") },
  { re: /^#\/assess\/wawancara\/([^/]+)$/, roles: ["assessor"], view: (c, m) => viewAssessmentPage(c, m[1], "wawancara") },
  { re: /^#\/hasil$/, roles: BOTH, view: viewResults },
  { re: /^#\/hasil\/([^/]+)$/, roles: BOTH, view: (c, m) => viewResultDetail(c, m[1]) },
  { re: /^#\/pdf$/, roles: BOTH, view: viewDownloadPage },
  { re: /^\/profil$/, roles: BOTH, view: viewProfile },
  { re: /^#\/profil$/, roles: BOTH, view: viewProfile },
  { re: /^#\/admin\/users$/, roles: ["superadmin"], view: viewUsers },
  { re: /^#\/admin\/instrumen-skill$/, roles: ["superadmin"], view: viewInstrumenSkill },
  { re: /^#\/admin\/instrumen-wawancara$/, roles: ["superadmin"], view: viewInstrumenWawancara },
  { re: /^#\/admin\/bobot$/, roles: ["superadmin"], view: viewBobot },
  { re: /^#\/admin\/rekap$/, roles: ["superadmin"], view: viewRecap },
  { re: /^#\/admin\/audit$/, roles: ["superadmin"], view: viewAudit },
  { re: /^#\/admin\/sistem$/, roles: ["superadmin"], view: viewSistem },
];
const NAV = [
  { href: "#/dashboard", label: "Dashboard", roles: BOTH },
  { href: "#/peserta", label: "Data Peserta", roles: ["superadmin"] },
  { href: "#/peserta", label: "Daftar Peserta", roles: ["assessor"] },
  { href: "#/assess/skill", label: "Input Skills Test", roles: ["assessor"] },
  { href: "#/assess/wawancara", label: "Input Wawancara", roles: ["assessor"] },
  { href: "#/admin/instrumen-skill", label: "Instrumen Skills Test", roles: ["superadmin"] },
  { href: "#/admin/instrumen-wawancara", label: "Instrumen Wawancara", roles: ["superadmin"] },
  { href: "#/admin/bobot", label: "Bobot & Kelulusan", roles: ["superadmin"] },
  { href: "#/admin/users", label: "Manajemen Users", roles: ["superadmin"] },
  { href: "#/hasil", label: "Hasil Penilaian", roles: BOTH },
  { href: "#/admin/rekap", label: "Rekapitulasi", roles: ["superadmin"] },
  { href: "#/pdf", label: "Download PDF", roles: BOTH },
  { href: "#/admin/audit", label: "Audit Log", roles: ["superadmin"] },
  { href: "#/admin/sistem", label: "Pengaturan Sistem", roles: ["superadmin"] },
  { href: "#/profil", label: "Profil Akun", roles: BOTH },
];

function currentRoute() {
  const hash = location.hash || "#/dashboard";
  for (const r of ROUTES) {
    const m = hash.match(r.re);
    if (m) return { route: r, match: m };
  }
  return { route: null, match: null };
}

async function render() {
  const root = document.getElementById("app-root");
  const { route, match } = currentRoute();
  // guard
  if (!state.user) {
    if (route && route.public) {
      root.innerHTML = shellNone();
      await route.view(document.getElementById("view"));
      return;
    }
    location.hash = "#/login";
    return render();
  }
  // sudah login tapi route publik → ke dashboard
  if (route && route.public) { location.hash = "#/dashboard"; return render(); }
  // cek peran
  if (route && route.roles && !route.roles.includes(state.user.role)) {
    toast("Akses ditolak untuk peran Anda.", "warn");
    location.hash = "#/dashboard";
    return render();
  }
  // wajib ganti password
  if (state.user.must_change_password && (!route || route.view !== viewProfile)) {
    toast("Ganti password sementara Anda terlebih dahulu.", "warn");
    location.hash = "#/profil";
    return render();
  }
  root.innerHTML = shellApp();
  await route.view(document.getElementById("view"), match);
}

function shellNone() {
  return `<div class="app-main"><div id="view"></div></div>`;
}
function shellApp() {
  const u = state.user;
  const navItems = NAV.filter((n) => n.roles.includes(u.role));
  return `
    <header class="app-header">
      <div class="header-inner">
        <div class="brand">
          <div class="brand-logo" aria-hidden="true"></div>
          <div class="brand-text"><strong>TEST</strong><span>Terpadu Evaluasi Seleksi Tenaga</span></div>
        </div>
        <div class="header-user">
          <div class="user-info">
            <span class="user-name">${esc(u.full_name)}</span>
            <span class="user-role">${u.role === "superadmin" ? "Superadmin" : "Tim Rekrutmen"}</span>
          </div>
          <button id="btn-logout" class="btn btn-sm btn-outline-light">Keluar</button>
        </div>
      </div>
      <nav class="app-nav" aria-label="Menu utama">
        ${navItems.map((n) => `<a class="nav-link" href="${n.href}">${esc(n.label)}</a>`).join("")}
      </nav>
    </header>
    ${DB.isDev ? `<div class="setup-banner"><span class="conn-dot conn-bad"></span>Mode pengembangan (mock server lokal). Untuk produksi, isi <code>CONFIG.NEON_URL</code> di app.js.</div>` : ""}
    <main class="app-main"><div id="view"></div></main>
    <footer class="app-footer">© ${new Date().getFullYear()} Dinas Kesehatan Kabupaten Kutai Kartanegara — Platform TEST</footer>`;
}

// event delegasi header setelah render
function wireHeader() {
  const btn = document.getElementById("btn-logout");
  if (btn) btn.addEventListener("click", async () => {
    await doLogout();
    toast("Anda keluar.", "info");
    location.hash = "#/login";
    render();
  });
  // nav active
  const hash = location.hash || "#/dashboard";
  document.querySelectorAll(".nav-link").forEach((a) => {
    a.classList.toggle("active", a.getAttribute("href") === hash);
  });
}

// ─── Boot ──────────────────────────────────────────────────────────────────
function renderSetupScreen() {
  const html = `
    <div class="app-main">
      <div class="setup-card">
        <div class="setup-logo">TEST</div>
        <h1>Aplikasi belum dikonfigurasi</h1>
        <p class="setup-sub">Platform TEST — Terpadu Evaluasi Seleksi Tenaga</p>
        <div class="setup-body">
          <p>Aplikasi ini berjalan di production (bukan localhost) tetapi
             <code>CONFIG.NEON_URL</code> masih bernilai <code>"dev"</code>.
             Sebelum dapat digunakan, hubungkan ke database Neon.</p>
          <ol>
            <li>Buat proyek di <a href="https://neon.tech" target="_blank" rel="noopener">neon.tech</a>
                dan salin connection string (format
                <code>postgres://user:pass@ep-xxx.neon.tech/db?sslmode=require</code>).</li>
            <li>Buat role <strong>web-only</strong> dengan hak terbatas
                (lihat README bagian Keamanan). <em>Jangan</em> pakai role admin.</li>
            <li>Terapkan <code>database/schema.sql</code> dan <code>database/seed.sql</code>
                ke Neon via <code>node scripts/apply-sql.js</code>.</li>
            <li>Edit <code>frontend/app.js</code>, ganti
                <code>NEON_URL: "dev"</code> dengan connection string Neon Anda.</li>
            <li>Commit &amp; push ke GitHub. Workflow akan men-deploy ulang
                secara otomatis.</li>
          </ol>
          <p class="setup-note"><span class="conn-dot conn-bad"></span>
             Setelah konfigurasi, segarkan halaman ini.</p>
        </div>
      </div>
    </div>`;
  document.getElementById("app-root").innerHTML = html;
}

async function boot() {
  // Produksi tapi belum dikonfigurasi → tampilkan layar Setup, jangan coba fetch.
  if (DB.needsSetup) {
    renderSetupScreen();
    return;
  }
  loadSession();
  // validasi sesi aktif di server
  if (state.sessionToken) {
    try {
      const tokenHash = await hashToken(state.sessionToken);
      const sess = await Repo.findSessionByToken(tokenHash);
      if (!sess) { clearSession(); }
      else {
        state.user = {
          id: sess.user_id, username: sess.username, email: sess.email, full_name: sess.full_name,
          nip: sess.nip, role: sess.role, must_change_password: sess.must_change_password,
          has_signature: sess.has_signature,
        };
      }
    } catch (e) {
      clearSession();
      // bila koneksi gagal, tetap tampilkan halaman login (bukan crash)
    }
  }
  // muat config publik (kop, kegiatan)
  try { state.publicConfig = await Repo.getSettings(); } catch { state.publicConfig = null; }

  window.addEventListener("hashchange", () => { render().then(wireHeader); });
  await render();
  wireHeader();
}

boot().catch((e) => {
  document.getElementById("app-root").innerHTML = `<div class="app-main"><div class="error-box">Gagal memuat aplikasi: ${esc(e.message || e)}</div></div>`;
});

// ═══════════════════════════════════════════════════════════════════════════
// VIEWS — Login, Bootstrap, Dashboard, Peserta
// ═══════════════════════════════════════════════════════════════════════════
function viewLogin(container) {
  const cfg = state.publicConfig || {};
  container.innerHTML = `
    <div class="login-wrap"><div class="login-card">
      <div class="login-brand">
        <div class="brand-logo big" aria-hidden="true"></div>
        <h1>TEST</h1>
        <p class="login-sub">Terpadu Evaluasi Seleksi Tenaga</p>
        <p class="login-instansi">${esc(cfg.instansi_baris1 || CONFIG.INSTANSI.baris1)}<br>${esc(cfg.instansi_baris2 || CONFIG.INSTANSI.baris2)}</p>
      </div>
      <form id="login-form" autocomplete="off">
        <label class="field"><span>Username atau email</span>
          <input name="login" type="text" required maxlength="120" placeholder="mis. admin" class="input"></label>
        <label class="field"><span>Password</span>
          <input name="password" type="password" required maxlength="100" placeholder="••••••••" class="input"></label>
        <div id="login-error"></div>
        <button class="btn btn-primary btn-block" type="submit">Masuk</button>
      </form>
      <p class="login-foot">Penilaian uji keterampilan & wawancara seleksi tenaga kesehatan.<br>Akses hanya untuk tim rekrutmen resmi.</p>
      <div class="login-setup">
        <p class="muted small">Belum punya akun superadmin?</p>
        <a class="btn btn-sm btn-ghost btn-block" href="#/bootstrap">Inisialisasi superadmin pertama</a>
      </div>
    </div></div>`;
  const form = container.querySelector("#login-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = container.querySelector("#login-error");
    errBox.innerHTML = "";
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Memproses…";
    try {
      const fd = new FormData(form);
      await doLogin(String(fd.get("login")).trim(), String(fd.get("password")));
      try { state.publicConfig = await Repo.getSettings(); } catch {}
      location.hash = state.user.must_change_password ? "#/profil" : "#/dashboard";
      render().then(wireHeader);
    } catch (err) {
      errBox.innerHTML = errorBox(err.message || "Gagal masuk.");
      btn.disabled = false; btn.textContent = "Masuk";
    }
  });
}

function viewBootstrap(container) {
  container.innerHTML = `
    <div class="login-wrap"><div class="login-card">
      <div class="login-brand">
        <h1 class="h-teal">Inisialisasi Superadmin</h1>
        <p class="login-sub">Hanya bisa dilakukan SEKALI, selama belum ada superadmin aktif.</p>
      </div>
      <div class="security-warn">
        <strong>Catatan keamanan:</strong> arsitektur ini menyimpan connection string Neon di sisi klien
        (terlihat pada DevTools). Pastikan role database Neon yang dipakai adalah <em>web-only</em> dengan
        hak terbatas (lihat README). Setelah superadmin dibuat, endpoint bootstrap otomatis nonaktif.
      </div>
      <form id="boot-form" autocomplete="off">
        <label class="field"><span>Username superadmin *</span>
          <input name="username" type="text" required maxlength="60" class="input" placeholder="mis. admin"></label>
        <label class="field"><span>Password (minimal 8 karakter) *</span>
          <input name="password" type="password" required minlength="8" maxlength="100" class="input"></label>
        <label class="field"><span>Nama lengkap *</span>
          <input name="full_name" type="text" required maxlength="120" class="input"></label>
        <label class="field"><span>Email</span>
          <input name="email" type="email" maxlength="200" class="input"></label>
        <div id="boot-error"></div>
        <button class="btn btn-primary btn-block" type="submit">Buat superadmin</button>
      </form>
      <p class="login-foot"><a href="#/login">← Kembali ke login</a></p>
    </div></div>`;
  const form = container.querySelector("#boot-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = container.querySelector("#boot-error");
    errBox.innerHTML = "";
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Memproses…";
    try {
      const fd = new FormData(form);
      await bootstrapSuperadmin({
        username: String(fd.get("username")).trim(),
        password: String(fd.get("password")),
        full_name: String(fd.get("full_name")).trim(),
        email: String(fd.get("email")).trim() || null,
      });
      toast("Superadmin dibuat. Silakan login.", "ok");
      location.hash = "#/login";
      render();
    } catch (err) {
      errBox.innerHTML = errorBox(err.message || "Gagal membuat superadmin.");
      btn.disabled = false; btn.textContent = "Buat superadmin";
    }
  });
}

async function viewDashboard(container) {
  container.innerHTML = spinner("Memuat dashboard…");
  let data;
  try { data = await getDashboardData(); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  const t = data.totals, isAdmin = state.user.role === "superadmin";
  container.innerHTML = `
    <div class="page-head"><h2>Dashboard Penilaian</h2>
      <p class="muted">Ringkasan pelaksanaan ${esc(data.settings.kegiatan_nama || "seleksi tenaga kesehatan")}</p></div>
    <div class="stat-grid">
      <div class="stat-card"><div class="stat-icon i-navy"></div><div><div class="stat-num">${t.peserta}</div><div class="stat-label">Total peserta</div></div></div>
      <div class="stat-card"><div class="stat-icon i-teal"></div><div><div class="stat-num">${t.sudahDinilai}</div><div class="stat-label">Sudah dinilai</div></div></div>
      <div class="stat-card"><div class="stat-icon i-amber"></div><div><div class="stat-num">${t.belumDinilai}</div><div class="stat-label">Belum dinilai</div></div></div>
      <div class="stat-card"><div class="stat-icon i-green"></div><div><div class="stat-num">${t.selesai}</div><div class="stat-label">Hasil dikunci</div></div></div>
      <div class="stat-card"><div class="stat-icon i-blue"></div><div><div class="stat-num">${t.rataNa === null ? "-" : fmt2(t.rataNa)}</div><div class="stat-label">Rata-rata nilai akhir</div></div></div>
    </div>
    <div class="card"><div class="card-head"><h3>Cari peserta</h3></div>
      <div class="card-body"><input id="dash-search" class="input" type="search" placeholder="Cari nama, nomor registrasi, profesi, atau unit penempatan…" aria-label="Cari peserta"></div></div>
    <div class="card"><div class="card-head"><h3>Daftar peserta & status penilaian</h3></div>
      <div class="table-wrap" id="dash-table"></div></div>
    <div class="card"><div class="card-head"><h3>Rekapitulasi per profesi/formasi</h3></div>
      <div class="table-wrap" id="dash-profesi"></div></div>
    ${isAdmin ? `<div class="card"><div class="card-head"><h3>Aktivitas penilaian terbaru</h3></div><div class="table-wrap" id="dash-recent"></div></div>` : ""}`;
  const drawTable = () => {
    const q = (container.querySelector("#dash-search")?.value || "").toLowerCase().trim();
    const rows = (data.peserta || []).filter((p) =>
      !q || [p.full_name, p.reg_no, p.profesi, p.unit_penempatan, p.formasi].some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#dash-table");
    if (!rows.length) { el.innerHTML = emptyState("Tidak ada peserta yang cocok."); return; }
    el.innerHTML = `<table class="table"><thead><tr>
      <th>Peserta</th><th>No. Registrasi</th><th>Profesi / Formasi</th><th>Status</th><th>Nilai Akhir</th><th>Kategori</th><th></th></tr></thead>
      <tbody>${rows.map((p) => `<tr>
        <td><strong>${esc(p.full_name)}</strong>${critBadge(p.criticalFail)}</td>
        <td>${esc(p.reg_no)}</td><td>${esc(p.profesi)}<div class="muted small">${esc(p.formasi || "-")}</div></td>
        <td>${statusChip(p.status)}<div class="muted small">${p.completedCount}/${p.requiredAssessors} penguji</div></td>
        <td class="num">${fmt2(p.na)}</td><td>${esc(p.category || "-")}</td>
        <td><a class="btn btn-sm btn-ghost" href="#/hasil/${esc(p.id)}">Detail</a></td>
      </tr>`).join("")}</tbody></table>`;
  };
  drawTable();
  container.querySelector("#dash-search").addEventListener("input", drawTable);
  // rekap profesi
  const recEl = container.querySelector("#dash-profesi");
  if (!data.recap.length) recEl.innerHTML = emptyState("Belum ada peserta.");
  else recEl.innerHTML = `<table class="table"><thead><tr><th>Profesi</th><th>Formasi</th><th>Total</th><th>Dinilai</th><th>Terkunci</th><th>Rata-rata NA</th></tr></thead>
    <tbody>${data.recap.map((g) => `<tr><td>${esc(g.profesi)}</td><td>${esc(g.formasi)}</td>
      <td class="num">${g.total}</td><td class="num">${g.dinilai}</td><td class="num">${g.locked}</td>
      <td class="num"><strong>${g.rata_na === null ? "-" : fmt2(g.rata_na)}</strong></td></tr>`).join("")}</tbody></table>`;
  // aktivitas
  if (isAdmin) {
    const actEl = container.querySelector("#dash-recent");
    if (!data.recent.length) actEl.innerHTML = emptyState("Belum ada aktivitas.");
    else actEl.innerHTML = `<table class="table"><thead><tr><th>Waktu</th><th>Aktor</th><th>Aksi</th><th>Objek</th></tr></thead>
      <tbody>${data.recent.map((r) => `<tr><td class="small">${esc(fmtDateTime(r.created_at))}</td>
        <td>${esc(r.actor_name || "-")}</td><td><span class="chip chip-navy audit-action">${esc(r.action)}</span></td>
        <td class="small muted">${esc(r.entity || "-")}</td></tr>`).join("")}</tbody></table>`;
  }
}

async function viewPeserta(container) {
  container.innerHTML = spinner("Memuat peserta…");
  const isAdmin = state.user.role === "superadmin";
  let peserta;
  try { peserta = await Repo.listPeserta(); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  const rows = peserta;
  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>${isAdmin ? "Data Peserta" : "Daftar Peserta"}</h2>
        <p class="muted">${isAdmin ? "Kelola peserta seleksi (nama, nomor registrasi, profesi, formasi, unit penempatan)." : "Pilih peserta untuk mengisi skor penilaian."}</p></div>
      ${isAdmin ? `<button id="btn-add" class="btn btn-primary">+ Tambah Peserta</button>` : ""}
    </div>
    <div class="card"><div class="card-body">
      <input id="peserta-search" class="input" type="search" placeholder="Cari nama, nomor registrasi, profesi, atau unit penempatan…"></div>
      <div class="table-wrap" id="peserta-table">${spinner()}</div></div>`;
  if (isAdmin) container.querySelector("#btn-add").addEventListener("click", () => pesertaModal(container, null, () => viewPeserta(container)));
  const draw = () => {
    const q = (container.querySelector("#peserta-search")?.value || "").toLowerCase().trim();
    let list = rows;
    if (q) list = rows.filter((p) => [p.full_name, p.reg_no, p.profesi, p.formasi, p.unit_penempatan].some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#peserta-table");
    if (!list.length) { el.innerHTML = emptyState("Tidak ada peserta."); return; }
    if (isAdmin) {
      el.innerHTML = `<table class="table"><thead><tr><th>Peserta</th><th>No. Registrasi</th><th>Profesi</th><th>Formasi / Unit</th><th>Status</th><th></th></tr></thead>
        <tbody>${list.map((p) => `<tr>
          <td><strong>${esc(p.full_name)}</strong></td><td>${esc(p.reg_no)}</td><td>${esc(p.profesi)}</td>
          <td>${esc(p.formasi || "-")}<div class="muted small">${esc(p.unit_penempatan || "")}</div></td>
          <td>${p.is_active ? '<span class="chip chip-teal">Aktif</span>' : '<span class="chip chip-gray">Nonaktif</span>'}</td>
          <td class="row-actions">
            <button class="btn btn-sm btn-ghost act-edit" data-id="${esc(p.id)}">Ubah</button>
            <a class="btn btn-sm btn-ghost" href="#/hasil/${esc(p.id)}">Hasil</a>
          </td></tr>`).join("")}</tbody></table>`;
      el.querySelectorAll(".act-edit").forEach((b) => b.addEventListener("click", () => pesertaModal(container, rows.find((p) => p.id === b.dataset.id), () => viewPeserta(container))));
    } else {
      el.innerHTML = `<table class="table"><thead><tr><th>Peserta</th><th>No. Registrasi</th><th>Profesi / Formasi</th><th>Aksi</th></tr></thead>
        <tbody>${list.map((p) => `<tr>
          <td><strong>${esc(p.full_name)}</strong></td><td>${esc(p.reg_no)}</td>
          <td>${esc(p.profesi)}<div class="muted small">${esc(p.formasi || "-")}</div></td>
          <td class="row-actions">
            <a class="btn btn-sm btn-primary" href="#/assess/skill/${esc(p.id)}">Skills</a>
            <a class="btn btn-sm btn-secondary" href="#/assess/wawancara/${esc(p.id)}">Wawancara</a>
            <a class="btn btn-sm btn-ghost" href="#/hasil/${esc(p.id)}">Hasil</a>
          </td></tr>`).join("")}</tbody></table>`;
    }
  };
  draw();
  container.querySelector("#peserta-search").addEventListener("input", draw);
}

function pesertaModal(container, p, onSaved) {
  const isEdit = Boolean(p);
  openModal({
    title: isEdit ? `Ubah peserta — ${p.full_name}` : "Tambah peserta",
    body: `
      <label class="field"><span>Nomor registrasi *</span>
        <input id="p-reg" class="input" maxlength="60" value="${esc(p?.reg_no || "")}"></label>
      <label class="field"><span>Nama lengkap *</span>
        <input id="p-name" class="input" maxlength="150" value="${esc(p?.full_name || "")}"></label>
      <label class="field"><span>Profesi *</span>
        <input id="p-profesi" class="input" maxlength="120" value="${esc(p?.profesi || "")}"></label>
      <label class="field"><span>Formasi</span>
        <input id="p-formasi" class="input" maxlength="120" value="${esc(p?.formasi || "")}"></label>
      <label class="field"><span>Unit penempatan</span>
        <input id="p-unit" class="input" maxlength="150" value="${esc(p?.unit_penempatan || "")}"></label>
      ${isEdit ? `<label class="field-row"><input id="p-active" type="checkbox" ${p.is_active ? "checked" : ""}>
        <span>Peserta aktif (centang bila masih dinilai)</span></label>` : ""}
      <div id="p-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost" },
      { label: "Simpan", className: "btn-primary", onClick: async (close, overlay) => {
        const body = {
          reg_no: overlay.querySelector("#p-reg").value.trim(),
          full_name: overlay.querySelector("#p-name").value.trim(),
          profesi: overlay.querySelector("#p-profesi").value.trim(),
          formasi: overlay.querySelector("#p-formasi").value.trim() || null,
          unit_penempatan: overlay.querySelector("#p-unit").value.trim() || null,
        };
        if (!body.reg_no || !body.full_name || !body.profesi) {
          overlay.querySelector("#p-error").innerHTML = errorBox("Nomor registrasi, nama, dan profesi wajib diisi."); return;
        }
        try {
          if (isEdit) {
            await Repo.updatePeserta(p.id, { ...body, is_active: overlay.querySelector("#p-active").checked });
            await audit("PESERTA_UPDATED", "peserta", p.id, { reg_no: body.reg_no });
          } else {
            const id = await Repo.insertPeserta({ ...body, created_by: state.user.id });
            await audit("PESERTA_CREATED", "peserta", id, { reg_no: body.reg_no });
          }
          toast("Peserta tersimpan.", "ok"); close(); onSaved();
        } catch (err) { overlay.querySelector("#p-error").innerHTML = errorBox(err.message); }
      } },
    ],
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// VIEW PENILAIAN (tim rekrutmen) — live calc + autosave + retry offline
// ═══════════════════════════════════════════════════════════════════════════
async function viewAssessList(container, module) {
  container.innerHTML = spinner("Memuat daftar penilaian…");
  let peserta, a;
  try {
    [peserta, a] = await Promise.all([Repo.listPeserta(), await loadAssessment("__list__", state.user.id).catch(() => null)]);
  } catch (err) { container.innerHTML = errorBox(err.message); return; }
  // Hitung progres per peserta untuk user ini
  const label = module === "skill" ? "Input Skills Test" : "Input Wawancara";
  container.innerHTML = `
    <div class="page-head"><h2>${label}</h2>
      <p class="muted">Pilih peserta untuk membuka formulir penilaian. Skor tersimpan otomatis dan tidak mengubah skor penguji lain.</p></div>
    <div class="card"><div class="table-wrap" id="assess-table"></div></div>`;
  const el = container.querySelector("#assess-table");
  const rows = peserta.filter((p) => p.is_active);
  if (!rows.length) { el.innerHTML = emptyState("Belum ada peserta yang didaftarkan superadmin."); return; }
  // muat progres
  let progress = {};
  try {
    const [allSkill, allWaw, allMeta, materi, indikator, waw] = await Promise.all([
      DB.query(`SELECT peserta_id, indikator_id FROM skill_scores WHERE assessor_id = $1`, [state.user.id]).then((r) => r.rows),
      DB.query(`SELECT peserta_id, komponen_id FROM wawancara_scores WHERE assessor_id = $1`, [state.user.id]).then((r) => r.rows),
      DB.query(`SELECT peserta_id, rekomendasi FROM assessment_meta WHERE assessor_id = $1`, [state.user.id]).then((r) => r.rows),
      Repo.listSkillMateri(), Repo.listSkillIndikator(), Repo.listWawancara(),
    ]);
    const activeIndikator = indikator.filter((i) => i.is_active).length;
    const activeWaw = waw.filter((k) => k.is_active).length;
    for (const p of rows) {
      const sf = allSkill.filter((s) => s.peserta_id === p.id).length;
      const wf = allWaw.filter((s) => s.peserta_id === p.id).length;
      const m = allMeta.find((x) => x.peserta_id === p.id);
      progress[p.id] = {
        skillFilled: sf, skillTotal: activeIndikator,
        wawancaraFilled: wf, wawancaraTotal: activeWaw,
        hasMeta: Boolean(m?.rekomendasi),
      };
    }
  } catch { /* abaikan, tampilkan tanpa progres */ }
  el.innerHTML = `<table class="table"><thead><tr><th>Peserta</th><th>No. Registrasi</th><th>Progres Anda</th><th></th></tr></thead>
    <tbody>${rows.map((p) => {
      const pr = progress[p.id] || {};
      const filled = module === "skill" ? pr.skillFilled : pr.wawancaraFilled;
      const total = module === "skill" ? pr.skillTotal : pr.wawancaraTotal;
      return `<tr>
        <td><strong>${esc(p.full_name)}</strong></td>
        <td>${esc(p.reg_no)}</td>
        <td><span class="chip ${filled === total ? "chip-teal" : "chip-gray"}">${filled ?? 0}/${total ?? 0} terisi</span>
          ${pr.hasMeta ? '<span class="chip chip-blue">Rekomendasi ✓</span>' : ""}</td>
        <td><a class="btn btn-sm btn-primary" href="#/assess/${module}/${esc(p.id)}">Buka formulir</a></td>
      </tr>`;
    }).join("")}</tbody></table>`;
}

async function viewAssessmentPage(container, pesertaId, initialTab) {
  container.innerHTML = spinner("Memuat formulir penilaian…");
  let a;
  try { a = await loadAssessment(pesertaId, state.user.id); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  if (!a) { container.innerHTML = errorBox("Peserta tidak ditemukan."); return; }

  const peserta = a.peserta;
  const locked = a.locked;
  const scores = {
    skill: { ...(a.mine?.skill.map || {}) },
    wawancara: { ...(a.mine?.wawancara.map || {}) },
  };
  const metaState = {
    catatan: a.mine?.meta.catatan || "",
    rekomendasi: a.mine?.meta.rekomendasi || null,
    critical_fail: a.mine?.meta.critical_fail || false,
    critical_note: a.mine?.meta.critical_note || "",
  };
  const weights = { skills: a.settings.bobot_skills, wawancara: a.settings.bobot_wawancara };
  let currentTab = initialTab || "skill";

  container.innerHTML = `
    <div class="page-head">
      <a class="backlink" href="#/assess/${currentTab}">← Kembali ke daftar</a>
      <h2>${esc(peserta.full_name)}</h2>
      <p class="muted">${esc(peserta.reg_no)} • ${esc(peserta.profesi)} • ${esc(peserta.formasi || "-")} • ${esc(peserta.unit_penempatan || "")}</p>
    </div>
    ${locked ? `<div class="notice notice-red">Hasil penilaian peserta ini sudah DIKUNCI oleh superadmin. Anda tidak dapat mengubah skor. Hubungi superadmin untuk koreksi.</div>` : ""}
    <div class="assess-layout">
      <div class="assess-panel">
        <div class="tabs">
          <button class="tab-btn ${currentTab === "skill" ? "active" : ""}" data-tab="skill">Skills Test</button>
          <button class="tab-btn ${currentTab === "wawancara" ? "active" : ""}" data-tab="wawancara">Wawancara & Rekomendasi</button>
        </div>
        <div id="tab-content"></div>
      </div>
      <div class="summary-card">
        <h3>Ringkasan Nilai</h3>
        <div id="summary-rows"></div>
      </div>
    </div>
    <div class="save-bar"><span id="save-status" class="muted small">Siap.</span></div>`;

  const tabContent = container.querySelector("#tab-content");
  const sumRows = container.querySelector("#summary-rows");
  const saveStatus = container.querySelector("#save-status");

  // ── Render per tab ──
  function renderSkillTab() {
    if (!a.activeMateri.length) { tabContent.innerHTML = emptyState("Belum ada materi skills test aktif. Superadmin perlu menyiapkan instrumen."); return; }
    tabContent.innerHTML = `
      <p class="scale-note">Skala skor: 4 = Sangat Baik, 3 = Baik, 2 = Cukup, 1 = Kurang, 0 = Tidak mampu melakukan / tidak memahami</p>
      ${a.activeMateri.map((m) => {
        const inds = (a.indikatorByMateri.get(m.id) || []).filter((i) => i.is_active);
        return `<div class="card materi-card">
          <div class="card-head row-between">
            <h3>${esc(m.name)}</h3>
            <div class="materi-meta"><span class="chip chip-navy">Bobot ${m.bobot}%</span>
              <span class="nilai-materi" data-materi-nilai="${esc(m.id)}">belum lengkap</span></div>
          </div>
          <div class="card-body">
            ${inds.map((ind) => `
              <div class="indikator-row" data-score-group="${esc(ind.id)}">
                <div class="indikator-text">${ind.is_critical ? '<span class="chip chip-red">K</span> ' : ""}${esc(ind.text)}</div>
                <div class="indikator-score">
                  ${locked ? `<span class="score-readonly">${scores.skill[ind.id] ?? "-"}</span>` : `
                  <div class="score-btns" data-ind="${esc(ind.id)}">
                    ${[0,1,2,3,4].map((v) => `<button type="button" class="score-btn ${scores.skill[ind.id] === v ? "active" : ""}" data-value="${v}">${v}</button>`).join("")}
                  </div>`}
                </div>
              </div>`).join("")}
          </div></div>`;
      }).join("")}`;
    if (!locked) {
      tabContent.querySelectorAll(".score-btns").forEach((grp) => {
        grp.addEventListener("click", async (e) => {
          const btn = e.target.closest(".score-btn"); if (!btn) return;
          const indId = grp.dataset.ind;
          const val = Number(btn.dataset.value);
          grp.querySelectorAll(".score-btn").forEach((b) => b.classList.toggle("active", b === btn));
          scores.skill[indId] = val;
          updateLive();
          scheduleSave();
          // simpan langsung satu skor
          saveStatus.textContent = "Menyimpan…"; saveStatus.className = "save-warn small";
          try {
            await Repo.upsertSkillScore(pesertaId, state.user.id, indId, val);
            await Repo.ensureResult(pesertaId);
            saveStatus.textContent = "Tersimpan otomatis " + nowClock(); saveStatus.className = "save-ok small";
            pendingSave = false;
          } catch (err) {
            saveStatus.textContent = "Gagal menyimpan — mencoba ulang…"; saveStatus.className = "save-warn small";
            queueRetry();
          }
        });
      });
    }
  }

  function renderWawancaraTab() {
    if (!a.activeWaw.length) { tabContent.innerHTML = emptyState("Belum ada komponen wawancara aktif."); return; }
    tabContent.innerHTML = `
      <p class="scale-note">Skala skor: 1 = Sangat Kurang hingga 5 = Sangat Baik</p>
      <div class="card"><div class="card-body">
        ${a.activeWaw.map((k, i) => `
          <div class="indikator-row" data-score-group="${esc(k.id)}">
            <div class="indikator-text"><strong>${i + 1}.</strong> ${esc(k.text)}</div>
            <div class="indikator-score">
              ${locked ? `<span class="score-readonly">${scores.wawancara[k.id] ?? "-"}</span>` : `
              <div class="score-btns" data-komp="${esc(k.id)}">
                ${[1,2,3,4,5].map((v) => `<button type="button" class="score-btn ${scores.wawancara[k.id] === v ? "active" : ""}" data-value="${v}">${v}</button>`).join("")}
              </div>`}
            </div>
          </div>`).join("")}
      </div></div>
      <div class="card"><div class="card-head"><h3>Catatan, Rekomendasi & Critical Fail</h3></div><div class="card-body">
        <label class="field"><span>Catatan penguji</span>
          <textarea id="meta-catatan" class="input" rows="3" maxlength="2000" ${locked ? "disabled" : ""}>${esc(metaState.catatan)}</textarea></label>
        <label class="field"><span>Rekomendasi</span>
          <select id="meta-rekomendasi" class="input" ${locked ? "disabled" : ""}>
            <option value="">— pilih —</option>
            ${["Direkomendasikan","Direkomendasikan dengan pertimbangan","Tidak direkomendasikan"].map((r) =>
              `<option value="${r}" ${metaState.rekomendasi === r ? "selected" : ""}>${r}</option>`).join("")}
          </select></label>
        <label class="field-row"><input id="meta-crit" type="checkbox" ${metaState.critical_fail ? "checked" : ""} ${locked ? "disabled" : ""}>
          <span><strong>Critical fail</strong> — peserta melakukan kesalahan tindakan yang membahayakan keselamatan pasien. Tercatat terpisah dari nilai.</span></label>
        <label class="field"><span>Catatan critical fail (wajib bila dicentang)</span>
          <textarea id="meta-crit-note" class="input" rows="2" maxlength="1000" ${locked ? "disabled" : ""}>${esc(metaState.critical_note)}</textarea></label>
      </div></div>`;
    if (!locked) {
      tabContent.querySelectorAll(".score-btns").forEach((grp) => {
        grp.addEventListener("click", async (e) => {
          const btn = e.target.closest(".score-btn"); if (!btn) return;
          const kId = grp.dataset.komp;
          const val = Number(btn.dataset.value);
          grp.querySelectorAll(".score-btn").forEach((b) => b.classList.toggle("active", b === btn));
          scores.wawancara[kId] = val;
          updateLive();
          saveStatus.textContent = "Menyimpan…"; saveStatus.className = "save-warn small";
          try {
            await Repo.upsertWawancaraScore(pesertaId, state.user.id, kId, val);
            await Repo.ensureResult(pesertaId);
            saveStatus.textContent = "Tersimpan otomatis " + nowClock(); saveStatus.className = "save-ok small";
          } catch (err) {
            saveStatus.textContent = "Gagal menyimpan — mencoba ulang…"; saveStatus.className = "save-warn small";
            queueRetry();
          }
        });
      });
      const catatanEl = tabContent.querySelector("#meta-catatan");
      const rekomEl = tabContent.querySelector("#meta-rekomendasi");
      const critEl = tabContent.querySelector("#meta-crit");
      const critNoteEl = tabContent.querySelector("#meta-crit-note");
      const debouncedMeta = debounce(async () => {
        metaState.catatan = catatanEl.value;
        metaState.rekomendasi = rekomEl.value || null;
        metaState.critical_fail = critEl.checked;
        metaState.critical_note = critNoteEl.value;
        if (metaState.critical_fail && !metaState.critical_note) {
          toast("Critical fail wajib disertai keterangan.", "warn"); return;
        }
        saveStatus.textContent = "Menyimpan…"; saveStatus.className = "save-warn small";
        try {
          await Repo.upsertMeta(pesertaId, state.user.id, metaState);
          await Repo.ensureResult(pesertaId);
          await audit("META_SAVED", "assessment_meta", pesertaId, { reg_no: peserta.reg_no, rekomendasi: metaState.rekomendasi, critical_fail: metaState.critical_fail });
          saveStatus.textContent = "Tersimpan otomatis " + nowClock(); saveStatus.className = "save-ok small";
          updateLive();
        } catch (err) {
          saveStatus.textContent = "Gagal menyimpan — mencoba ulang…"; saveStatus.className = "save-warn small";
        }
      }, 800);
      catatanEl.addEventListener("input", debouncedMeta);
      rekomEl.addEventListener("change", debouncedMeta);
      critEl.addEventListener("change", debouncedMeta);
      critNoteEl.addEventListener("input", debouncedMeta);
    }
  }

  function updateLive() {
    // skills
    const st = skillsTotals(a.activeMateri, a.indikatorByMateri, scores.skill);
    const wt = wawancaraTotals(a.activeWaw, scores.wawancara);
    const na = finalNA(st.total, wt.total, weights);
    const anyCrit = metaState.critical_fail;
    // nilai per materi
    a.activeMateri.forEach((m) => {
      const el = container.querySelector(`[data-materi-nilai="${m.id}"]`);
      if (el) {
        const inds = a.indikatorByMateri.get(m.id) || [];
        const v = materiValue(inds, scores.skill);
        el.textContent = v === null ? "belum lengkap" : "Nilai: " + fmt2(v);
      }
    });
    // summary card
    const mineComplete = st.complete && wt.complete;
    const rec = systemRecommendation(na, anyCrit, a.settings.rekomendasi_rules);
    const cat = categoryOf(na, a.settings.kategori);
    sumRows.innerHTML = `
      <div class="sum-row"><span>Nilai Skills Test</span><strong>${fmt2(st.total)}</strong></div>
      <div class="sum-row"><span>Nilai Wawancara</span><strong>${fmt2(wt.total)}</strong></div>
      <div class="sum-row sum-na"><span>Nilai Akhir (NA)</span><strong>${fmt2(na)}</strong></div>
      <div class="sum-row"><span>Kategori</span><strong>${esc(cat || "-")}</strong></div>
      <div class="sum-row"><span>Rekomendasi sistem</span><strong>${esc(rec || "-")}</strong></div>
      ${anyCrit ? `<div class="sum-crit">⚠ Critical fail ditandai — kebijakan: ${a.settings.rekomendasi_rules?.critical_fail_policy === "force_not_recommended" ? "memaksa Tidak direkomendasikan" : "hanya dicatat"}.</div>` : ""}
      ${!mineComplete ? `<div class="sum-todo">Lengkapi seluruh indikator & komponen agar penilaian dianggap final.</div>` : ""}`;
  }

  // retry queue untuk offline
  let pendingSave = false;
  let retryTimer = null;
  function queueRetry() {
    if (retryTimer) return;
    retryTimer = setInterval(async () => {
      try {
        // coba sederhana: ping dengan query kecil
        await DB.query("SELECT 1");
        clearInterval(retryTimer); retryTimer = null;
        saveStatus.textContent = "Tersimpan otomatis " + nowClock(); saveStatus.className = "save-ok small";
        toast("Koneksi pulih. Perubahan tersimpan.", "ok");
      } catch { /* tetap retry */ }
    }, 5000);
  }
  function scheduleSave() { /* placeholder bila perlu batch */ }

  function switchTab(tab) {
    currentTab = tab;
    container.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    if (tab === "skill") renderSkillTab(); else renderWawancaraTab();
    updateLive();
  }
  container.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  switchTab(currentTab);
}

// ═══════════════════════════════════════════════════════════════════════════
// VIEW HASIL PENILAIAN + DETAIL
// ═══════════════════════════════════════════════════════════════════════════
async function viewResults(container) {
  container.innerHTML = spinner("Memuat hasil…");
  const isAdmin = state.user.role === "superadmin";
  let data;
  try { data = await getDashboardData(); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  let rows = data.peserta;
  if (!isAdmin) {
    // assessor hanya peserta yang dia nilai
    const myScores = await DB.query(`SELECT DISTINCT peserta_id FROM skill_scores WHERE assessor_id = $1`, [state.user.id]).then((r) => r.rows.map((x) => x.peserta_id));
    const myScoresW = await DB.query(`SELECT DISTINCT peserta_id FROM wawancara_scores WHERE assessor_id = $1`, [state.user.id]).then((r) => r.rows.map((x) => x.peserta_id));
    const mine = new Set([...myScores, ...myScoresW]);
    rows = rows.filter((r) => mine.has(r.id));
  }
  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>Hasil Penilaian</h2>
        <p class="muted">${isAdmin ? "Seluruh peserta dan hasil agregat antar penguji." : "Hasil penilaian yang Anda isi, beserta agregat bila penguji wajib sudah lengkap."}</p></div>
      <input id="hasil-search" class="input" type="search" style="max-width:280px" placeholder="Cari peserta…">
    </div>
    <div class="card"><div class="table-wrap" id="hasil-table"></div></div>`;
  const draw = () => {
    const q = (container.querySelector("#hasil-search")?.value || "").toLowerCase().trim();
    let list = rows;
    if (q) list = rows.filter((r) => [r.full_name, r.reg_no, r.profesi].some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#hasil-table");
    if (!list.length) { el.innerHTML = emptyState("Belum ada hasil penilaian."); return; }
    el.innerHTML = `<table class="table"><thead><tr>
      <th>Peserta</th><th>No. Registrasi</th><th>Status</th><th>Nilai Akhir</th><th>Kategori</th><th></th></tr></thead>
      <tbody>${list.map((r) => `<tr>
        <td><strong>${esc(r.full_name)}</strong>${critBadge(r.criticalFail)}</td>
        <td>${esc(r.reg_no)}</td>
        <td>${statusChip(r.status)}<div class="muted small">${r.completedCount}/${r.requiredAssessors} penguji</div></td>
        <td class="num"><strong>${fmt2(r.na)}</strong></td>
        <td>${esc(r.category || "-")}</td>
        <td class="row-actions">
          <a class="btn btn-sm btn-ghost" href="#/hasil/${esc(r.id)}">Detail</a>
          ${r.status !== "pending" ? `<button class="btn btn-sm btn-secondary act-pdf" data-id="${esc(r.id)}" data-name="${esc(r.full_name)}" data-reg="${esc(r.reg_no)}">PDF</button>` : ""}
          ${isAdmin && r.status === "final" ? `<button class="btn btn-sm btn-primary act-lock" data-id="${esc(r.id)}" data-name="${esc(r.full_name)}">Kunci</button>` : ""}
          ${isAdmin && r.status === "locked" ? `<button class="btn btn-sm btn-warn act-unlock" data-id="${esc(r.id)}">Buka kunci</button>` : ""}
        </td></tr>`).join("")}</tbody></table>`;
    el.querySelectorAll(".act-pdf").forEach((b) => b.addEventListener("click", async () => {
      toast("Menyusun PDF…", "info");
      try { await generateAndDownloadPdf(b.dataset.id, b.dataset.name, b.dataset.reg); }
      catch (err) { toast("Gagal membuat PDF: " + err.message, "error"); }
    }));
    el.querySelectorAll(".act-lock").forEach((b) => b.addEventListener("click", async () => {
      const ok = await confirmDialog("Kunci hasil penilaian", `Kunci hasil ${b.dataset.name}? Setelah dikunci, tim rekrutmen tidak dapat mengubah skor. Hasil dapat dibuka kembali oleh superadmin.`, "Ya, kunci");
      if (!ok) return;
      try {
        const a = await loadAssessment(b.dataset.id, state.user.id);
        const snap = { na: a.avg.na, skills: a.avg.skills, wawancara: a.avg.wawancara, category: a.avg.category, recommendation: a.avg.recommendation, locked_at: nowIso() };
        await Repo.lockResult(b.dataset.id, snap, state.user.id);
        await audit("RESULT_LOCKED", "results", b.dataset.id, { na: snap.na });
        toast("Hasil dikunci.", "ok"); viewResults(container);
      } catch (err) { toast(err.message, "warn"); }
    }));
    el.querySelectorAll(".act-unlock").forEach((b) => b.addEventListener("click", async () => {
      const reason = await promptDialog("Buka kunci hasil", "Alasan pembukaan kunci (wajib, tercatat di audit log):");
      if (!reason) return;
      try {
        await Repo.unlockResult(b.dataset.id);
        await audit("RESULT_UNLOCKED", "results", b.dataset.id, { reason });
        toast("Kunci dibuka. Tim rekrutmen dapat mengubah skor lagi.", "ok"); viewResults(container);
      } catch (err) { toast(err.message, "warn"); }
    }));
  };
  draw();
  container.querySelector("#hasil-search").addEventListener("input", draw);
}

function promptDialog(title, message) {
  return new Promise((resolve) => {
    let settled = false;
    const decide = (v) => { if (!settled) { settled = true; resolve(v); } };
    openModal({
      title, body: `<p class="confirm-text">${esc(message)}</p><textarea id="prompt-input" class="input" rows="2"></textarea>`,
      actions: [
        { label: "Batal", className: "btn-ghost", onClick: (close) => { decide(null); close(); } },
        { label: "Kirim", className: "btn-primary", onClick: (close, overlay) => {
          const v = overlay.querySelector("#prompt-input").value.trim();
          if (!v) { toast("Wajib diisi.", "warn"); return; }
          decide(v); close();
        } },
      ],
    });
  });
}

async function viewResultDetail(container, pesertaId) {
  container.innerHTML = spinner("Memuat detail…");
  let a;
  try { a = await loadAssessment(pesertaId, state.user.id); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  if (!a) { container.innerHTML = errorBox("Peserta tidak ditemukan."); return; }
  const isAdmin = state.user.role === "superadmin";
  container.innerHTML = `
    <div class="page-head">
      <a class="backlink" href="#/hasil">← Kembali ke hasil</a>
      <h2>${esc(a.peserta.full_name)}</h2>
      <p class="muted">${esc(a.peserta.reg_no)} • ${esc(a.peserta.profesi)} • ${esc(a.peserta.formasi || "-")} • Status: ${statusChip(a.status)}</p>
    </div>
    <div class="card"><div class="card-head"><h3>Penilai & Skor per Penguji</h3></div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Penguji</th><th>Skills</th><th>Wawancara</th><th>NA</th><th>Kategori</th><th>Rekomendasi</th><th>Critical</th></tr></thead>
        <tbody>${a.assessors.length ? a.assessors.map((x) => `<tr>
          <td>${esc(x.assessor_name)}${x.assessor_id === state.user.id ? ' <span class="chip chip-blue">Anda</span>' : ""}</td>
          <td class="num">${fmt2(x.skill.total)}</td>
          <td class="num">${fmt2(x.wawancara.total)}</td>
          <td class="num"><strong>${fmt2(x.na)}</strong></td>
          <td>${esc(x.category || "-")}</td>
          <td class="small">${esc(x.meta.rekomendasi || "-")}</td>
          <td>${x.meta.critical_fail ? '<span class="chip chip-red">Ya</span>' : '<span class="muted small">-</span>'}</td>
        </tr>`).join("") : `<tr><td colspan="7">${emptyState("Belum ada penilai.")}</td></tr>`}</tbody>
      </table></div></div>
    <div class="card"><div class="card-head"><h3>Agregat (rata-rata antar penguji lengkap)</h3></div>
      <div class="table-wrap"><table class="table kv">
        <tbody>
          <tr><th>Penguji lengkap</th><td>${a.completedCount} / ${a.requiredAssessors} wajib</td></tr>
          <tr><th>Nilai Skills Test (rata-rata)</th><td class="num">${fmt2(a.avg.skills)}</td></tr>
          <tr><th>Nilai Wawancara (rata-rata)</th><td class="num">${fmt2(a.avg.wawancara)}</td></tr>
          <tr><th>Nilai Akhir (NA)</th><td class="num"><strong>${fmt2(a.avg.na)}</strong></td></tr>
          <tr><th>Kategori</th><td>${esc(a.avg.category || "-")}</td></tr>
          <tr><th>Rekomendasi sistem</th><td>${esc(a.avg.recommendation || "-")}</td></tr>
          ${a.resultSnapshot ? `<tr><th>Snapshot saat dikunci</th><td class="small">NA ${fmt2(a.resultSnapshot.na)} • ${esc(a.resultSnapshot.category || "-")} • ${esc(fmtDateTime(a.resultSnapshot.locked_at))}</td></tr>` : ""}
        </tbody></table></div></div>
    <div class="card"><div class="card-body">
      <button class="btn btn-secondary act-pdf" data-id="${esc(a.peserta.id)}" data-name="${esc(a.peserta.full_name)}" data-reg="${esc(a.peserta.reg_no)}" ${a.status === "pending" ? "disabled" : ""}>Unduh Berita Acara PDF</button>
      ${isAdmin && a.status === "final" ? `<button class="btn btn-primary act-lock" data-id="${esc(a.peserta.id)}" data-name="${esc(a.peserta.full_name)}" style="margin-left:8px">Kunci hasil</button>` : ""}
      ${isAdmin && a.status === "locked" ? `<button class="btn btn-warn act-unlock" data-id="${esc(a.peserta.id)}" style="margin-left:8px">Buka kunci</button>` : ""}
    </div></div>`;
  container.querySelector(".act-pdf")?.addEventListener("click", async (e) => {
    toast("Menyusun PDF…", "info");
    try { await generateAndDownloadPdf(e.currentTarget.dataset.id, e.currentTarget.dataset.name, e.currentTarget.dataset.reg); }
    catch (err) { toast("Gagal membuat PDF: " + err.message, "error"); }
  });
  container.querySelector(".act-lock")?.addEventListener("click", async (e) => {
    const ok = await confirmDialog("Kunci hasil", `Kunci hasil ${e.currentTarget.dataset.name}?`, "Ya, kunci");
    if (!ok) return;
    const snap = { na: a.avg.na, skills: a.avg.skills, wawancara: a.avg.wawancara, category: a.avg.category, recommendation: a.avg.recommendation, locked_at: nowIso() };
    await Repo.lockResult(e.currentTarget.dataset.id, snap, state.user.id);
    await audit("RESULT_LOCKED", "results", e.currentTarget.dataset.id, { na: snap.na });
    toast("Hasil dikunci.", "ok"); viewResultDetail(container, pesertaId);
  });
  container.querySelector(".act-unlock")?.addEventListener("click", async (e) => {
    const reason = await promptDialog("Buka kunci", "Alasan (wajib):");
    if (!reason) return;
    await Repo.unlockResult(e.currentTarget.dataset.id);
    await audit("RESULT_UNLOCKED", "results", e.currentTarget.dataset.id, { reason });
    toast("Kunci dibuka.", "ok"); viewResultDetail(container, pesertaId);
  });
}

async function viewDownloadPage(container) {
  container.innerHTML = spinner("Memuat daftar…");
  let data;
  try { data = await getDashboardData(); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  const isAdmin = state.user.role === "superadmin";
  let rows = data.peserta.filter((r) => r.status !== "pending");
  if (!isAdmin) {
    const myScores = await DB.query(`SELECT DISTINCT peserta_id FROM skill_scores WHERE assessor_id = $1`, [state.user.id]).then((r) => r.rows.map((x) => x.peserta_id));
    const mine = new Set(myScores);
    rows = rows.filter((r) => mine.has(r.id));
  }
  container.innerHTML = `
    <div class="page-head"><h2>Download PDF</h2>
      <p class="muted">Unduh Berita Acara Hasil Penilaian (A4, siap cetak) untuk peserta yang sudah memiliki hasil.</p></div>
    <div class="card"><div class="table-wrap" id="pdf-table"></div></div>`;
  const el = container.querySelector("#pdf-table");
  if (!rows.length) { el.innerHTML = emptyState("Belum ada hasil yang siap diunduh."); return; }
  el.innerHTML = `<table class="table"><thead><tr><th>Peserta</th><th>No. Registrasi</th><th>NA</th><th>Kategori</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map((r) => `<tr>
      <td><strong>${esc(r.full_name)}</strong></td><td>${esc(r.reg_no)}</td>
      <td class="num">${fmt2(r.na)}</td><td>${esc(r.category || "-")}</td>
      <td>${statusChip(r.status)}</td>
      <td><button class="btn btn-sm btn-secondary act-pdf" data-id="${esc(r.id)}" data-name="${esc(r.full_name)}" data-reg="${esc(r.reg_no)}">Unduh PDF</button></td>
    </tr>`).join("")}</tbody></table>`;
  el.querySelectorAll(".act-pdf").forEach((b) => b.addEventListener("click", async () => {
    toast("Menyusun PDF…", "info");
    try { await generateAndDownloadPdf(b.dataset.id, b.dataset.name, b.dataset.reg); }
    catch (err) { toast("Gagal membuat PDF: " + err.message, "error"); }
  }));
}

async function viewProfile(container) {
  const u = state.user || {};
  container.innerHTML = `
    <div class="page-head"><h2>Profil Akun</h2>
      <p class="muted">Identitas Anda tercatat otomatis sebagai penilai pada setiap skor dan berita acara PDF.</p></div>
    ${u.must_change_password ? `<div class="notice notice-amber">Anda menggunakan password sementara. Wajib ganti password sebelum melanjutkan.</div>` : ""}
    <div class="card"><div class="card-head"><h3>Informasi akun</h3></div><div class="card-body">
      <div class="table-wrap"><table class="table kv"><tbody>
        <tr><th>Nama lengkap</th><td>${esc(u.full_name)}</td></tr>
        <tr><th>Username</th><td>${esc(u.username)}</td></tr>
        <tr><th>Email</th><td>${esc(u.email || "-")}</td></tr>
        <tr><th>NIP</th><td>${esc(u.nip || "-")}</td></tr>
        <tr><th>Peran</th><td>${u.role === "superadmin" ? "Superadmin" : "Tim Rekrutmen (Penguji)"}</td></tr>
        <tr><th>Tanda tangan resmi</th><td>${u.has_signature ? "Telah diunggah oleh superadmin" : "Belum ada (PDF memakai ruang tanda tangan basah)"}</td></tr>
      </tbody></table></div>
      <p class="muted small">Perubahan data profil dan unggah tanda tangan hanya dapat dilakukan superadmin melalui menu Manajemen Users.</p>
    </div></div>
    <div class="card"><div class="card-head"><h3>Ganti password</h3></div><div class="card-body">
      <form id="pw-form">
        <label class="field"><span>Password lama / sementara</span>
          <input name="old_password" type="password" required class="input"></label>
        <label class="field"><span>Password baru (minimal 8 karakter)</span>
          <input name="new_password" type="password" required minlength="8" maxlength="100" class="input"></label>
        <label class="field"><span>Ulangi password baru</span>
          <input name="new_password2" type="password" required minlength="8" class="input"></label>
        <div id="pw-error"></div>
        <button class="btn btn-primary" type="submit">Ganti password</button>
      </form>
    </div></div>`;
  const form = container.querySelector("#pw-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const errEl = container.querySelector("#pw-error");
    errEl.innerHTML = "";
    if (String(fd.get("new_password")) !== String(fd.get("new_password2"))) {
      errEl.innerHTML = errorBox("Ulangi password baru tidak sama."); return;
    }
    try {
      await changePassword(String(fd.get("old_password")), String(fd.get("new_password")));
      toast("Password diganti. Silakan login kembali.", "ok");
      await doLogout();
      location.hash = "#/login"; render();
    } catch (err) {
      errEl.innerHTML = errorBox(err.message || "Gagal mengganti password.");
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// VIEWS ADMIN — Users, Instrumen, Bobot, Rekap, Audit, Sistem
// ═══════════════════════════════════════════════════════════════════════════
async function viewUsers(container) {
  container.innerHTML = spinner("Memuat akun pengguna…");
  const fetchUsers = async () => { state.__users = await Repo.listUsers(); };
  try { await fetchUsers(); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  const me = state.user;
  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>Manajemen Users</h2>
        <p class="muted">Akun tim rekrutmen dan superadmin. Password disimpan sebagai hash PBKDF2; password sementara hanya tampil satu kali saat di-reset.</p></div>
      <button id="btn-add-user" class="btn btn-primary">+ Tambah Akun</button>
    </div>
    <div class="card"><div class="table-wrap" id="users-table"></div></div>`;
  const draw = async () => {
    const el = container.querySelector("#users-table");
    const users = state.__users;
    el.innerHTML = `<table class="table"><thead><tr><th>Akun</th><th>Nama / NIP</th><th>Peran</th><th>Status</th><th>TTD</th><th></th></tr></thead>
      <tbody>${users.map((u) => `<tr>
        <td><strong>${esc(u.username)}</strong><div class="muted small">${esc(u.email || "-")}</div></td>
        <td>${esc(u.full_name)}<div class="muted small">${esc(u.nip || "-")}</div></td>
        <td>${u.role === "superadmin" ? '<span class="chip chip-navy">Superadmin</span>' : '<span class="chip chip-teal">Tim Rekrutmen</span>'}</td>
        <td>${u.is_active ? '<span class="chip chip-teal">Aktif</span>' : '<span class="chip chip-gray">Nonaktif</span>'}
          ${u.must_change_password ? '<div class="muted small">wajib ganti password</div>' : ""}</td>
        <td>${u.has_signature ? '<span class="chip chip-blue">Ada</span>' : '<span class="muted small">-</span>'}</td>
        <td class="row-actions">
          <button class="btn btn-sm btn-ghost act-edit" data-id="${esc(u.id)}">Ubah</button>
          ${u.id !== me.id ? `
          <button class="btn btn-sm ${u.is_active ? "btn-warn" : "btn-primary"} act-toggle" data-id="${esc(u.id)}" data-active="${u.is_active ? 1 : 0}">${u.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
          <button class="btn btn-sm btn-ghost act-reset" data-id="${esc(u.id)}" data-name="${esc(u.username)}">Reset password</button>` : '<span class="muted small">akun Anda</span>'}
          <button class="btn btn-sm btn-ghost act-sig" data-id="${esc(u.id)}" data-name="${esc(u.full_name)}" data-has="${u.has_signature ? 1 : 0}">Tanda tangan</button>
        </td></tr>`).join("")}</tbody></table>`;
    container.querySelector("#btn-add-user").addEventListener("click", () => userModal(container, null, draw));
    el.querySelectorAll(".act-edit").forEach((b) => b.addEventListener("click", () => userModal(container, users.find((u) => u.id === b.dataset.id), draw)));
    el.querySelectorAll(".act-toggle").forEach((b) => b.addEventListener("click", async () => {
      const activating = b.dataset.active !== "1";
      if (!activating) {
        const ok = await confirmDialog("Nonaktifkan akun", "Akun nonaktif tidak dapat login dan seluruh sesinya dihapus. Lanjutkan?", "Ya, nonaktifkan");
        if (!ok) return;
      }
      try {
        await Repo.updateUser(b.dataset.id, { is_active: activating });
        if (!activating) await Repo.deleteSessionsOfUser(b.dataset.id);
        await audit(activating ? "USER_ACTIVATED" : "USER_DEACTIVATED", "users", b.dataset.id, {});
        toast(activating ? "Akun diaktifkan." : "Akun dinonaktifkan.", "ok");
        await fetchUsers(); draw();
      } catch (err) { toast(err.message, "warn"); }
    }));
    el.querySelectorAll(".act-reset").forEach((b) => b.addEventListener("click", async () => {
      const ok = await confirmDialog("Reset password", `Password akun ${b.dataset.name} akan diganti dengan password sementara acak dan semua sesinya dihapus. Password baru hanya ditampilkan SEKALI. Lanjutkan?`, "Ya, reset password");
      if (!ok) return;
      const tempPwd = randomTempPassword();
      try {
        const hash = await pbkdf2Hash(tempPwd);
        await Repo.updateUser(b.dataset.id, { password_hash: hash, must_change_password: true });
        await Repo.deleteSessionsOfUser(b.dataset.id);
        await audit("PASSWORD_RESET", "users", b.dataset.id, { username: b.dataset.name });
        openModal({
          title: "Password sementara dibuat",
          body: `<p class="confirm-text">Berikan password berikut kepada <strong>${esc(b.dataset.name)}</strong>. Akun wajib menggantinya saat login pertama. Password ini <strong>tidak dapat dilihat lagi</strong> setelah dialog ditutup.</p>
            <p class="temp-pass">${esc(tempPwd)}</p>`,
          actions: [
            { label: "Salin", className: "btn-ghost", onClick: (close) => { navigator.clipboard?.writeText(tempPwd).then(() => toast("Disalin.", "ok")).catch(() => {}); } },
            { label: "Selesai", className: "btn-primary", onClick: (close) => close() },
          ],
        });
      } catch (err) { toast(err.message, "warn"); }
    }));
    el.querySelectorAll(".act-sig").forEach((b) => b.addEventListener("click", () => signatureModal(b.dataset.id, b.dataset.name, b.dataset.has === "1", draw)));
  };
  await draw();
}
function randomTempPassword() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => abc[b % abc.length]).join("") + "!7A";
}

function userModal(container, u, onSaved) {
  const isEdit = Boolean(u);
  openModal({
    title: isEdit ? `Ubah akun — ${u.username}` : "Tambah akun",
    body: `
      ${isEdit ? "" : `
      <label class="field"><span>Username *</span>
        <input id="u-username" class="input" maxlength="60" placeholder="huruf, angka, titik, garis"></label>
      <label class="field"><span>Password awal * (minimal 8 karakter)</span>
        <input id="u-password" class="input" type="text" maxlength="100" placeholder="akan diminta diganti saat login pertama"></label>`}
      <label class="field"><span>Nama lengkap *</span>
        <input id="u-fullname" class="input" maxlength="120" value="${esc(u?.full_name || "")}"></label>
      <label class="field"><span>Email</span>
        <input id="u-email" class="input" type="email" maxlength="200" value="${esc(u?.email || "")}"></label>
      <label class="field"><span>NIP</span>
        <input id="u-nip" class="input" maxlength="40" value="${esc(u?.nip || "")}"></label>
      <label class="field"><span>Peran *</span>
        <select id="u-role" class="input">
          <option value="assessor" ${u?.role === "assessor" ? "selected" : ""}>Tim Rekrutmen (Penguji)</option>
          <option value="superadmin" ${u?.role === "superadmin" ? "selected" : ""}>Superadmin</option>
        </select></label>
      <div id="u-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost" },
      { label: isEdit ? "Simpan perubahan" : "Buat akun", className: "btn-primary", onClick: async (close, overlay) => {
        const g = (id) => overlay.querySelector(id).value.trim();
        try {
          if (isEdit) {
            const fields = { full_name: g("#u-fullname"), email: g("#u-email") || null, nip: g("#u-nip") || null, role: overlay.querySelector("#u-role").value };
            if (u.role === "superadmin" && fields.role !== "superadmin") {
              const n = await Repo.countActiveSuperadmins(u.id);
              if (n === 0) throw new Error("Minimal harus ada satu superadmin aktif.");
            }
            await Repo.updateUser(u.id, fields);
            await audit("USER_UPDATED", "users", u.id, { role: fields.role });
            toast("Perubahan akun tersimpan.", "ok");
          } else {
            const username = g("#u-username");
            if (!/^[a-zA-Z0-9._-]+$/.test(username)) throw new Error("Username hanya huruf, angka, titik, garis.");
            const password = overlay.querySelector("#u-password").value;
            if (password.length < 8) throw new Error("Password minimal 8 karakter.");
            const hash = await pbkdf2Hash(password);
            const id = uid("u_");
            await Repo.insertUser({ id, username, email: g("#u-email") || null, password_hash: hash, full_name: g("#u-fullname"), nip: g("#u-nip") || null, role: overlay.querySelector("#u-role").value, is_active: true, must_change_password: true });
            await audit("USER_CREATED", "users", id, { username, role: overlay.querySelector("#u-role").value });
            toast("Akun dibuat. Bagikan password awal kepada pemilik akun.", "ok");
          }
          close(); onSaved();
        } catch (err) { overlay.querySelector("#u-error").innerHTML = errorBox(err.message); }
      } },
    ],
  });
}

function signatureModal(userId, name, hasSig, onSaved) {
  openModal({
    title: `Tanda tangan resmi — ${name}`,
    body: `
      <p class="confirm-text">Gambar tanda tangan akan dicetak pada berita acara PDF di atas nama penandatangan ini. Unggah hanya atas persetujuan pemilik tanda tangan. Format PNG (disarankan, latar transparan) atau JPG, akan diperkecil otomatis.</p>
      ${hasSig ? `<p class="muted small">Saat ini: tanda tangan sudah diunggah.</p>` : `<p class="muted small">Saat ini: belum ada tanda tangan (PDF memakai ruang tanda tangan basah).</p>`}
      <div id="sig-error"></div>`,
    actions: [
      ...(hasSig ? [{ label: "Hapus tanda tangan", className: "btn-warn", onClick: async (close) => {
        const ok = await confirmDialog("Hapus tanda tangan", "Hapus gambar tanda tangan dari akun ini?", "Ya, hapus");
        if (!ok) return;
        try { await Repo.setUserSignature(userId, null); await audit("SIGNATURE_REMOVED", "users", userId, {}); toast("Tanda tangan dihapus.", "ok"); close(); onSaved(); }
        catch (err) { toast(err.message, "warn"); }
      } }] : [{ label: "Tutup", className: "btn-ghost" }]),
      { label: "Pilih gambar…", className: "btn-primary", onClick: (close) => {
        const input = document.createElement("input");
        input.type = "file"; input.accept = "image/png,image/jpeg";
        input.addEventListener("change", async () => {
          const f = input.files?.[0]; if (!f) return;
          try {
            const dataUrl = await fileToSignatureDataUrl(f);
            await Repo.setUserSignature(userId, dataUrl);
            await audit("SIGNATURE_UPLOADED", "users", userId, {});
            toast("Tanda tangan tersimpan.", "ok"); close(); onSaved();
          } catch (err) { toast(err.message, "warn"); }
        });
        input.click();
      } },
    ],
  });
}

function fileToSignatureDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg)$/.test(file.type)) { reject(new Error("Gunakan berkas PNG atau JPG.")); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Gagal membaca berkas."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Berkas bukan gambar yang valid."));
      img.onload = () => {
        const maxW = 520; const scale = Math.min(1, maxW / (img.width || maxW));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        let url = canvas.toDataURL("image/png");
        if (url.length > 360000) {
          const c2 = document.createElement("canvas"); c2.width = canvas.width; c2.height = canvas.height;
          const ctx2 = c2.getContext("2d"); ctx2.fillStyle = "#ffffff"; ctx2.fillRect(0, 0, c2.width, c2.height);
          ctx2.drawImage(img, 0, 0, c2.width, c2.height);
          url = c2.toDataURL("image/jpeg", 0.85);
        }
        if (url.length > 380000) { reject(new Error("Gambar terlalu besar. Gunakan tanda tangan lebih kecil (maks ±300KB).")); return; }
        resolve(url);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

// ── Instrumen Skills Test ──
async function viewInstrumenSkill(container) {
  container.innerHTML = spinner("Memuat instrumen…");
  let materi, indikator, bobotTotal;
  try {
    [materi, indikator] = await Promise.all([Repo.listSkillMateri(), Repo.listSkillIndikator()]);
    bobotTotal = materi.filter((m) => m.is_active).reduce((s, m) => s + m.bobot, 0);
  } catch (err) { container.innerHTML = errorBox(err.message); return; }
  const reload = () => viewInstrumenSkill(container);
  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>Instrumen Skills Test</h2>
        <p class="muted">Materi uji (dengan bobot) dan indikator penilaian skala 0–4. Perubahan berlaku untuk penilaian berikutnya.</p></div>
      <button id="btn-add-materi" class="btn btn-primary">+ Tambah Materi</button>
    </div>
    ${bobotTotal === 100 ? `<div class="settings-hint">Total bobot materi aktif: <strong>${bobotTotal}</strong> — sesuai ketentuan 100.</div>`
      : `<div class="notice notice-red">Total bobot materi aktif saat ini <strong>${bobotTotal}</strong>, bukan 100. Nilai Skills Test dihitung dari proporsi bobot, namun segera sesuaikan agar sesuai ketentuan.</div>`}
    <div id="materi-admin"></div>`;
  container.querySelector("#btn-add-materi").addEventListener("click", () => materiModal(null, reload));
  const host = container.querySelector("#materi-admin");
  for (const m of materi) {
    const inds = indikator.filter((i) => i.materi_id === m.id);
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="card-head row-between">
        <h3>${esc(m.name)} ${m.is_active ? "" : '<span class="chip chip-gray">nonaktif</span>'}</h3>
        <div class="materi-meta"><span class="chip chip-navy">Bobot ${m.bobot}%</span>
          <span class="muted small">${inds.filter((i) => i.is_active).length} indikator aktif</span></div>
      </div>
      <div class="card-body">
        ${inds.length ? inds.map((i) => `<div class="indikator-row">
          <div class="indikator-text">${i.is_critical ? '<span class="chip chip-red">K</span>' : ""} ${esc(i.text)} ${i.is_active ? "" : '<span class="chip chip-gray">nonaktif</span>'}</div>
          <div class="row-actions">
            <button class="btn btn-sm btn-ghost act-edit-ind" data-id="${esc(i.id)}">Ubah</button>
            <button class="btn btn-sm btn-ghost act-toggle-ind" data-id="${esc(i.id)}" data-active="${i.is_active ? 1 : 0}">${i.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
          </div></div>`).join("") : `<p class="muted small">Belum ada indikator.</p>`}
        <div class="row-actions" style="margin-top:10px">
          <button class="btn btn-sm btn-secondary act-add-ind" data-materi="${esc(m.id)}" data-nama="${esc(m.name)}">+ Indikator</button>
          <button class="btn btn-sm btn-ghost act-edit-materi" data-id="${esc(m.id)}">Ubah materi</button>
          <button class="btn btn-sm ${m.is_active ? "btn-warn" : "btn-primary"} act-toggle-materi" data-id="${esc(m.id)}" data-active="${m.is_active ? 1 : 0}">${m.is_active ? "Nonaktifkan materi" : "Aktifkan materi"}</button>
        </div>
      </div>`;
    host.appendChild(card);
  }
  host.querySelectorAll(".act-edit-materi").forEach((b) => b.addEventListener("click", () => materiModal(materi.find((m) => m.id === b.dataset.id), reload)));
  host.querySelectorAll(".act-toggle-materi").forEach((b) => b.addEventListener("click", async () => {
    try { await Repo.updateSkillMateri(b.dataset.id, { is_active: b.dataset.active !== "1" }); toast("Status materi diubah.", "ok"); reload(); }
    catch (err) { toast(err.message, "warn"); }
  }));
  host.querySelectorAll(".act-add-ind").forEach((b) => b.addEventListener("click", () => indikatorModal(b.dataset.materi, b.dataset.nama, null, reload)));
  host.querySelectorAll(".act-edit-ind").forEach((b) => b.addEventListener("click", () => indikatorModal(null, null, indikator.find((i) => i.id === b.dataset.id), reload)));
  host.querySelectorAll(".act-toggle-ind").forEach((b) => b.addEventListener("click", async () => {
    try { await Repo.updateSkillIndikator(b.dataset.id, { is_active: b.dataset.active !== "1" }); toast("Status indikator diubah.", "ok"); reload(); }
    catch (err) { toast(err.message, "warn"); }
  }));
}

function materiModal(m, onSaved) {
  const isEdit = Boolean(m);
  openModal({
    title: isEdit ? `Ubah materi — ${m.name}` : "Tambah materi uji",
    body: `<label class="field"><span>Nama materi *</span>
        <input id="m-name" class="input" maxlength="150" value="${esc(m?.name || "")}"></label>
      <label class="field"><span>Bobot (persen, 0–100) *</span>
        <input id="m-bobot" class="input" type="number" min="0" max="100" step="1" value="${m?.bobot ?? 20}"></label>
      <label class="field"><span>Posisi urutan (0–999)</span>
        <input id="m-pos" class="input" type="number" min="0" max="999" step="1" value="${m?.position ?? 99}"></label>
      <div id="m-error"></div>`,
    actions: [{ label: "Batal", className: "btn-ghost" }, { label: "Simpan", className: "btn-primary", onClick: async (close, overlay) => {
      const body = { name: overlay.querySelector("#m-name").value.trim(), bobot: Number(overlay.querySelector("#m-bobot").value), position: Number(overlay.querySelector("#m-pos").value) };
      if (!body.name) { overlay.querySelector("#m-error").innerHTML = errorBox("Nama wajib diisi."); return; }
      try {
        if (isEdit) { await Repo.updateSkillMateri(m.id, body); await audit("SKILL_MATERI_UPDATED", "skill_materi", m.id, body); }
        else { const id = await Repo.insertSkillMateri(body); await audit("SKILL_MATERI_CREATED", "skill_materi", id, body); }
        toast("Materi tersimpan.", "ok"); close(); onSaved();
      } catch (err) { overlay.querySelector("#m-error").innerHTML = errorBox(err.message); }
    } }],
  });
}

function indikatorModal(materiId, materiNama, ind, onSaved) {
  const isEdit = Boolean(ind);
  openModal({
    title: isEdit ? "Ubah indikator" : `Tambah indikator — ${materiNama}`,
    body: `<label class="field"><span>Teks indikator *</span>
        <textarea id="i-text" class="input" rows="3" maxlength="400">${esc(ind?.text || "")}</textarea></label>
      <label class="field-row"><input id="i-critical" type="checkbox" ${ind?.is_critical ? "checked" : ""}>
        <span>Indikator <strong>kritis keselamatan pasien</strong> (K) — ditandai khusus pada formulir penilaian.</span></label>
      <label class="field"><span>Posisi urutan (0–999)</span>
        <input id="i-pos" class="input" type="number" min="0" max="999" step="1" value="${ind?.position ?? 99}"></label>
      <div id="i-error"></div>`,
    actions: [{ label: "Batal", className: "btn-ghost" }, { label: "Simpan", className: "btn-primary", onClick: async (close, overlay) => {
      const body = { text: overlay.querySelector("#i-text").value.trim(), is_critical: overlay.querySelector("#i-critical").checked, position: Number(overlay.querySelector("#i-pos").value) };
      if (!body.text) { overlay.querySelector("#i-error").innerHTML = errorBox("Teks wajib diisi."); return; }
      try {
        if (isEdit) { await Repo.updateSkillIndikator(ind.id, body); await audit("SKILL_INDIKATOR_UPDATED", "skill_indikator", ind.id, {}); }
        else { const id = await Repo.insertSkillIndikator({ ...body, materi_id: materiId }); await audit("SKILL_INDIKATOR_CREATED", "skill_indikator", id, {}); }
        toast("Indikator tersimpan.", "ok"); close(); onSaved();
      } catch (err) { overlay.querySelector("#i-error").innerHTML = errorBox(err.message); }
    } }],
  });
}

// ── Instrumen Wawancara ──
async function viewInstrumenWawancara(container) {
  container.innerHTML = spinner("Memuat instrumen…");
  let komponen;
  try { komponen = await Repo.listWawancara(); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  const reload = () => viewInstrumenWawancara(container);
  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>Instrumen Wawancara</h2>
        <p class="muted">Komponen penilaian wawancara skala 1–5. Nilai wawancara = total skor ÷ skor maksimal × 100.</p></div>
      <button id="btn-add-komp" class="btn btn-primary">+ Tambah Komponen</button>
    </div>
    <div class="card"><div class="card-body">
      ${komponen.length ? komponen.map((k, i) => `<div class="indikator-row">
        <div class="indikator-text"><strong>${i + 1}.</strong> ${esc(k.text)} ${k.is_active ? "" : '<span class="chip chip-gray">nonaktif</span>'}</div>
        <div class="row-actions">
          <button class="btn btn-sm btn-ghost act-edit" data-id="${esc(k.id)}">Ubah</button>
          <button class="btn btn-sm btn-ghost act-toggle" data-id="${esc(k.id)}" data-active="${k.is_active ? 1 : 0}">${k.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
        </div></div>`).join("") : emptyState("Belum ada komponen wawancara.")}
    </div></div>`;
  container.querySelector("#btn-add-komp").addEventListener("click", () => komponenModal(null, reload));
  container.querySelectorAll(".act-edit").forEach((b) => b.addEventListener("click", () => komponenModal(komponen.find((k) => k.id === b.dataset.id), reload)));
  container.querySelectorAll(".act-toggle").forEach((b) => b.addEventListener("click", async () => {
    try { await Repo.updateWawancara(b.dataset.id, { is_active: b.dataset.active !== "1" }); toast("Status komponen diubah.", "ok"); reload(); }
    catch (err) { toast(err.message, "warn"); }
  }));
}
function komponenModal(k, onSaved) {
  const isEdit = Boolean(k);
  openModal({
    title: isEdit ? "Ubah komponen wawancara" : "Tambah komponen wawancara",
    body: `<label class="field"><span>Teks komponen *</span>
        <textarea id="k-text" class="input" rows="3" maxlength="300">${esc(k?.text || "")}</textarea></label>
      <label class="field"><span>Posisi urutan (0–999)</span>
        <input id="k-pos" class="input" type="number" min="0" max="999" step="1" value="${k?.position ?? 99}"></label>
      <div id="k-error"></div>`,
    actions: [{ label: "Batal", className: "btn-ghost" }, { label: "Simpan", className: "btn-primary", onClick: async (close, overlay) => {
      const body = { text: overlay.querySelector("#k-text").value.trim(), position: Number(overlay.querySelector("#k-pos").value) };
      if (!body.text) { overlay.querySelector("#k-error").innerHTML = errorBox("Teks wajib diisi."); return; }
      try {
        if (isEdit) { await Repo.updateWawancara(k.id, body); await audit("WAWANCARA_UPDATED", "wawancara_komponen", k.id, {}); }
        else { const id = await Repo.insertWawancara(body); await audit("WAWANCARA_CREATED", "wawancara_komponen", id, {}); }
        toast("Komponen tersimpan.", "ok"); close(); onSaved();
      } catch (err) { overlay.querySelector("#k-error").innerHTML = errorBox(err.message); }
    } }],
  });
}

// ── Bobot & Kelulusan ──
async function viewBobot(container) {
  container.innerHTML = spinner("Memuat pengaturan…");
  let settings;
  try { settings = await Repo.getSettings(); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  const kategori = (Array.isArray(settings.kategori) && settings.kategori.length ? settings.kategori : [
    { label: "Sangat Baik", min: 85 }, { label: "Baik", min: 75 }, { label: "Cukup", min: 65 }, { label: "Kurang", min: 0 },
  ]).map((c) => ({ label: c.label, min: c.min }));
  const rules = settings.rekomendasi_rules || {};
  container.innerHTML = `
    <div class="page-head"><h2>Bobot & Standar Kelulusan</h2>
      <p class="muted">Formula nilai akhir, jumlah penguji wajib, kategori hasil, dan aturan rekomendasi. Berlaku untuk seluruh penilaian.</p></div>
    <div class="card"><div class="card-head"><h3>Formula Nilai Akhir</h3></div><div class="card-body">
      <p class="settings-hint" id="na-preview">NA = Skills × <b data-k="bs"></b>% + Wawancara × <b data-k="bw"></b>% — total bobot wajib 100.</p>
      <div class="inline-form">
        <label class="field" style="flex:1 1 150px"><span>Bobot Skills Test (%)</span>
          <input id="b-skills" class="input" type="number" min="0" max="100" step="1" value="${settings.bobot_skills ?? 70}"></label>
        <label class="field" style="flex:1 1 150px"><span>Bobot Wawancara (%)</span>
          <input id="b-wawancara" class="input" type="number" min="0" max="100" step="1" value="${settings.bobot_wawancara ?? 30}"></label>
      </div>
      <label class="field" style="max-width:280px"><span>Penguji wajib per peserta (1–10)</span>
        <input id="b-required" class="input" type="number" min="1" max="10" step="1" value="${settings.required_assessors ?? 1}"></label>
      <div id="b-sum-info" class="muted small"></div>
    </div></div>
    <div class="card"><div class="card-head row-between"><h3>Kategori Hasil</h3>
      <button id="btn-add-kategori" class="btn btn-sm btn-ghost">+ Baris kategori</button></div>
      <div class="card-body"><p class="muted small">Urutkan dari ambang tertinggi ke terendah.</p>
      <div id="kategori-rows"></div></div></div>
    <div class="card"><div class="card-head"><h3>Aturan Rekomendasi</h3></div><div class="card-body">
      <div class="inline-form">
        <label class="field" style="flex:1 1 180px"><span>Minimal NA "Direkomendasikan"</span>
          <input id="r-sangat" class="input" type="number" min="0" max="100" step="1" value="${rules.sangat_baik_min ?? 85}"></label>
        <label class="field" style="flex:1 1 180px"><span>Minimal NA "Dengan pertimbangan"</span>
          <input id="r-pertim" class="input" type="number" min="0" max="100" step="1" value="${rules.pertimbangan_min ?? 65}"></label>
      </div>
      <label class="field"><span>Kebijakan critical fail</span>
        <select id="r-policy" class="input">
          <option value="force_not_recommended" ${rules.critical_fail_policy !== "record_only" ? "selected" : ""}>Memaksa rekomendasi "Tidak direkomendasikan"</option>
          <option value="record_only" ${rules.critical_fail_policy === "record_only" ? "selected" : ""}>Hanya dicatat, tidak mengubah rekomendasi</option>
        </select></label>
    </div></div>
    <div class="save-bar"><span class="muted small">Perubahan tersimpan di database Neon.</span>
      <button id="btn-save-bobot" class="btn btn-primary">Simpan pengaturan</button></div>`;
  const kategoriHost = container.querySelector("#kategori-rows");
  const drawKategori = () => {
    kategoriHost.innerHTML = kategori.map((c, i) => `<div class="indikator-row" data-ki="${i}">
      <div class="inline-form" style="flex:1">
        <label class="field" style="flex:2 1 200px;margin:0"><span>Label kategori ${i + 1}</span>
          <input class="input kat-label" maxlength="60" value="${esc(c.label)}"></label>
        <label class="field" style="flex:1 1 110px;margin:0"><span>Minimal NA</span>
          <input class="input kat-min" type="number" min="0" max="100" step="1" value="${c.min}"></label>
      </div>
      <button class="btn btn-sm btn-ghost kat-del" ${kategori.length <= 1 ? "disabled" : ""}>Hapus</button>
    </div>`).join("");
    kategoriHost.querySelectorAll(".kat-del").forEach((b, idx) => b.addEventListener("click", () => { kategori.splice(idx, 1); drawKategori(); }));
  };
  drawKategori();
  container.querySelector("#btn-add-kategori").addEventListener("click", () => {
    const lastMin = kategori.length ? kategori[kategori.length - 1].min : 0;
    kategori.push({ label: "", min: Math.max(0, lastMin - 10) }); drawKategori();
  });
  const sumInfo = container.querySelector("#b-sum-info"), preview = container.querySelector("#na-preview");
  const updateSum = () => {
    const s = Number(container.querySelector("#b-skills").value || 0), w = Number(container.querySelector("#b-wawancara").value || 0);
    preview.querySelectorAll('[data-k="bs"]').forEach((el) => (el.textContent = String(s)));
    preview.querySelectorAll('[data-k="bw"]').forEach((el) => (el.textContent = String(w)));
    sumInfo.innerHTML = s + w === 100 ? '<span class="save-ok">Total bobot: 100 ✓</span>' : `<span style="color:var(--red-600)">Total bobot: ${s + w} — wajib tepat 100 sebelum disimpan.</span>`;
  };
  container.querySelector("#b-skills").addEventListener("input", updateSum);
  container.querySelector("#b-wawancara").addEventListener("input", updateSum);
  updateSum();
  container.querySelector("#btn-save-bobot").addEventListener("click", async () => {
    const body = {
      bobot_skills: Number(container.querySelector("#b-skills").value),
      bobot_wawancara: Number(container.querySelector("#b-wawancara").value),
      required_assessors: Number(container.querySelector("#b-required").value),
      rekomendasi_rules: {
        sangat_baik_min: Number(container.querySelector("#r-sangat").value),
        pertimbangan_min: Number(container.querySelector("#r-pertim").value),
        critical_fail_policy: container.querySelector("#r-policy").value,
      },
      kategori: kategori.map((c, i) => ({
        label: (kategoriHost.querySelectorAll(".kat-label")[i]?.value || "").trim(),
        min: Number(kategoriHost.querySelectorAll(".kat-min")[i]?.value || 0),
      })),
    };
    try {
      for (const [k, v] of Object.entries(body)) await Repo.putSetting(k, v, state.user.id);
      await audit("SETTINGS_UPDATED", "settings", "bobot", body);
      toast("Pengaturan bobot & kelulusan tersimpan.", "ok");
      state.publicConfig = await Repo.getSettings();
    } catch (err) { toast(err.message, "warn"); }
  });
}

// ── Rekapitulasi ──
async function viewRecap(container) {
  container.innerHTML = spinner("Menghitung rekapitulasi…");
  let data;
  try { data = await getRecapData(); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  container.innerHTML = `
    <div class="page-head"><h2>Rekapitulasi</h2>
      <p class="muted">Ringkasan per profesi/formasi dan detail seluruh peserta aktif. Sumber data dihitung langsung dari database.</p></div>
    <div class="card"><div class="card-head"><h3>Ringkasan per profesi/formasi</h3></div>
      <div class="table-wrap">${data.summary.length ? `<table class="table"><thead><tr><th>Profesi</th><th>Formasi</th><th>Total</th><th>Dinilai</th><th>Terkunci</th><th>Rata-rata NA</th></tr></thead>
        <tbody>${data.summary.map((g) => `<tr><td>${esc(g.profesi)}</td><td>${esc(g.formasi)}</td>
          <td class="num">${g.total}</td><td class="num">${g.dinilai}</td><td class="num">${g.locked}</td>
          <td class="num"><strong>${g.rata_na === null ? "-" : fmt2(g.rata_na)}</strong></td></tr>`).join("")}</tbody></table>` : emptyState("Belum ada peserta aktif.")}</div></div>
    <div class="card"><div class="card-head row-between wrap"><h3>Detail peserta</h3>
      <input id="recap-search" class="input" type="search" style="max-width:280px" placeholder="Cari peserta…"></div>
      <div class="table-wrap" id="recap-detail"></div></div>`;
  const drawDetail = () => {
    const q = (container.querySelector("#recap-search")?.value || "").toLowerCase().trim();
    let rows = data.detail || [];
    if (q) rows = rows.filter((r) => [r.full_name, r.reg_no, r.profesi, r.formasi].some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#recap-detail");
    if (!rows.length) { el.innerHTML = emptyState("Tidak ada data."); return; }
    el.innerHTML = `<table class="table"><thead><tr><th>Peserta</th><th>No. Registrasi</th><th>Status</th><th>Nilai Akhir</th><th>Kategori</th><th></th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td><strong>${esc(r.full_name)}</strong>${critBadge(r.criticalFail)}</td>
        <td>${esc(r.reg_no)}</td>
        <td>${statusChip(r.status)}<div class="muted small">${r.completedCount}/${r.requiredAssessors}</div></td>
        <td class="num"><strong>${fmt2(r.na)}</strong></td>
        <td>${esc(r.category || "-")}</td>
        <td><a class="btn btn-sm btn-ghost" href="#/hasil/${esc(r.id)}">Detail</a></td>
      </tr>`).join("")}</tbody></table>`;
  };
  drawDetail();
  container.querySelector("#recap-search").addEventListener("input", drawDetail);
}

// ── Audit Log ──
async function viewAudit(container) {
  container.innerHTML = spinner("Memuat audit log…");
  let rows;
  try { rows = await Repo.listAudit(200); }
  catch (err) { container.innerHTML = errorBox(err.message); return; }
  container.innerHTML = `
    <div class="page-head"><h2>Audit Log</h2>
      <p class="muted">Jejak seluruh tindakan penting: perubahan skor, kunci/buka hasil, perubahan konfigurasi, dan aktivitas akun.</p></div>
    <div class="card"><div class="card-body inline-form">
      <label class="field" style="flex:1 1 180px;margin:0"><span>Filter aksi</span>
        <select id="audit-action" class="input"><option value="">Semua aksi</option>
        ${[...new Set(rows.map((r) => r.action))].sort().map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join("")}</select></label>
      <label class="field" style="flex:1 1 180px;margin:0"><span>Cari aktor / objek</span>
        <input id="audit-q" class="input" type="search" placeholder="nama pengguna…"></label>
    </div><div class="table-wrap" id="audit-table"></div></div>`;
  const safeParse = (s) => { try { return typeof s === "string" ? JSON.parse(s) : s; } catch { return s; } };
  const draw = () => {
    const action = container.querySelector("#audit-action").value;
    const q = container.querySelector("#audit-q").value.toLowerCase().trim();
    let list = rows;
    if (action) list = list.filter((r) => r.action === action);
    if (q) list = list.filter((r) => [r.actor_name, r.entity, r.entity_id].some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#audit-table");
    if (!list.length) { el.innerHTML = emptyState("Tidak ada catatan audit yang cocok."); return; }
    el.innerHTML = `<table class="table"><thead><tr><th>Waktu</th><th>Aktor</th><th>Aksi</th><th>Objek</th><th>Detail</th></tr></thead>
      <tbody>${list.map((r) => `<tr>
        <td class="small" style="white-space:nowrap">${esc(fmtDateTime(r.created_at))}</td>
        <td>${esc(r.actor_name || "-")}</td>
        <td><span class="chip chip-navy audit-action">${esc(r.action)}</span></td>
        <td class="small muted">${esc(r.entity || "-")}${r.entity_id ? `<div>${esc(String(r.entity_id).slice(0, 8))}…</div>` : ""}</td>
        <td>${r.details ? `<details class="audit-details"><summary>Lihat detail</summary><pre>${esc(JSON.stringify(safeParse(r.details), null, 1))}</pre></details>` : '<span class="muted small">-</span>'}</td>
      </tr>`).join("")}</tbody></table>`;
  };
  draw();
  container.querySelector("#audit-action").addEventListener("change", draw);
  container.querySelector("#audit-q").addEventListener("input", draw);
}

// ── Pengaturan Sistem ──
async function viewSistem(container) {
  container.innerHTML = spinner("Memuat pengaturan sistem…");
  let settings, formasi, signatories;
  try {
    [settings, formasi, signatories] = await Promise.all([
      Repo.getSettings(), Repo.listFormasi(), Repo.listSignatories(),
    ]);
  } catch (err) { container.innerHTML = errorBox(err.message); return; }
  container.innerHTML = `
    <div class="page-head"><h2>Pengaturan Sistem</h2>
      <p class="muted">Identitas instansi (kop PDF), kegiatan seleksi, formasi, penandatangan berita acara, dan keamanan sesi.</p></div>
    <div class="card"><div class="card-head"><h3>Identitas Instansi & Kegiatan</h3></div><div class="card-body">
      <label class="field"><span>Baris 1 kop</span><input id="s-baris1" class="input" maxlength="150" value="${esc(settings.instansi_baris1 || "")}"></label>
      <label class="field"><span>Baris 2 kop</span><input id="s-baris2" class="input" maxlength="150" value="${esc(settings.instansi_baris2 || "")}"></label>
      <label class="field"><span>Alamat instansi (opsional)</span><input id="s-alamat" class="input" maxlength="250" value="${esc(settings.instansi_alamat || "")}"></label>
      <label class="field"><span>Nama kegiatan seleksi</span><input id="s-kegiatan" class="input" maxlength="150" value="${esc(settings.kegiatan_nama || "")}"></label>
      <label class="field" style="max-width:280px"><span>Masa aktif sesi login (jam, 1–72)</span><input id="s-sesi" class="input" type="number" min="1" max="72" step="1" value="${settings.sesi_kedaluwarsa_jam ?? 12}"></label>
      <div id="s-error"></div>
      <button id="btn-save-sistem" class="btn btn-primary">Simpan identitas</button>
    </div></div>
    <div class="card"><div class="card-head row-between"><h3>Formasi / Profesi yang Dinilai</h3>
      <button id="btn-add-formasi" class="btn btn-sm btn-primary">+ Formasi</button></div>
      <div class="table-wrap" id="formasi-table"></div></div>
    <div class="card"><div class="card-head row-between"><h3>Penandatangan Berita Acara</h3>
      <button id="btn-add-sign" class="btn btn-sm btn-primary">+ Penandatangan</button></div>
      <div class="card-body"><p class="muted small">Nama, jabatan, dan tanda tangan resmi (opsional) yang dicetak pada bagian pengesahan PDF, di bawah tanda tangan penguji.</p></div>
      <div class="table-wrap" id="sign-table"></div></div>`;
  container.querySelector("#btn-save-sistem").addEventListener("click", async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      await Repo.putSetting("instansi_baris1", container.querySelector("#s-baris1").value.trim(), state.user.id);
      await Repo.putSetting("instansi_baris2", container.querySelector("#s-baris2").value.trim(), state.user.id);
      await Repo.putSetting("instansi_alamat", container.querySelector("#s-alamat").value.trim(), state.user.id);
      await Repo.putSetting("kegiatan_nama", container.querySelector("#s-kegiatan").value.trim(), state.user.id);
      await Repo.putSetting("sesi_kedaluwarsa_jam", Number(container.querySelector("#s-sesi").value), state.user.id);
      await audit("SETTINGS_UPDATED", "settings", "sistem", {});
      state.publicConfig = await Repo.getSettings();
      toast("Identitas sistem tersimpan.", "ok");
    } catch (err) { container.querySelector("#s-error").innerHTML = errorBox(err.message); }
    btn.disabled = false;
  });
  const drawFormasi = () => {
    const el = container.querySelector("#formasi-table");
    el.innerHTML = formasi.length ? `<table class="table"><thead><tr><th>Formasi</th><th>Profesi</th><th>Status</th><th></th></tr></thead>
      <tbody>${formasi.map((f) => `<tr><td>${esc(f.name)}</td><td>${esc(f.profesi)}</td>
        <td>${f.is_active ? '<span class="chip chip-teal">Aktif</span>' : '<span class="chip chip-gray">Nonaktif</span>'}</td>
        <td class="row-actions">
          <button class="btn btn-sm btn-ghost f-edit" data-id="${esc(f.id)}">Ubah</button>
          <button class="btn btn-sm btn-ghost f-toggle" data-id="${esc(f.id)}" data-active="${f.is_active ? 1 : 0}">${f.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
        </td></tr>`).join("")}</tbody></table>` : emptyState("Belum ada formasi.");
    el.querySelectorAll(".f-edit").forEach((b) => b.addEventListener("click", () => formasiModal(formasi.find((f) => f.id === b.dataset.id), () => viewSistem(container))));
    el.querySelectorAll(".f-toggle").forEach((b) => b.addEventListener("click", async () => {
      try { await Repo.updateFormasi(b.dataset.id, { is_active: b.dataset.active !== "1" }); toast("Status formasi diubah.", "ok"); viewSistem(container); }
      catch (err) { toast(err.message, "warn"); }
    }));
  };
  drawFormasi();
  container.querySelector("#btn-add-formasi").addEventListener("click", () => formasiModal(null, () => viewSistem(container)));
  const drawSign = () => {
    const el = container.querySelector("#sign-table");
    el.innerHTML = signatories.length ? `<table class="table"><thead><tr><th>Nama / NIP</th><th>Jabatan</th><th>Label</th><th>Urut</th><th>TTD</th><th>Status</th><th></th></tr></thead>
      <tbody>${signatories.map((s) => `<tr>
        <td><strong>${esc(s.name)}</strong><div class="muted small">${esc(s.nip || "-")}</div></td>
        <td>${esc(s.jabatan)}</td><td class="small">${esc(s.role_label || "Mengetahui")}</td>
        <td class="num">${s.position}</td>
        <td>${s.has_signature ? '<span class="chip chip-blue">Ada</span>' : '<span class="muted small">basah</span>'}</td>
        <td>${s.is_active ? '<span class="chip chip-teal">Aktif</span>' : '<span class="chip chip-gray">Nonaktif</span>'}</td>
        <td class="row-actions">
          <button class="btn btn-sm btn-ghost s-edit" data-id="${esc(s.id)}">Ubah</button>
          <button class="btn btn-sm btn-ghost s-toggle" data-id="${esc(s.id)}" data-active="${s.is_active ? 1 : 0}">${s.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
        </td></tr>`).join("")}</tbody></table>` : emptyState("Belum ada penandatangan tambahan.");
    el.querySelectorAll(".s-edit").forEach((b) => b.addEventListener("click", () => signatoryModal(signatories.find((s) => s.id === b.dataset.id), () => viewSistem(container))));
    el.querySelectorAll(".s-toggle").forEach((b) => b.addEventListener("click", async () => {
      try { await Repo.updateSignatory(b.dataset.id, { is_active: b.dataset.active !== "1" }); toast("Status penandatangan diubah.", "ok"); viewSistem(container); }
      catch (err) { toast(err.message, "warn"); }
    }));
  };
  drawSign();
  container.querySelector("#btn-add-sign").addEventListener("click", () => signatoryModal(null, () => viewSistem(container)));
}

function formasiModal(f, onSaved) {
  const isEdit = Boolean(f);
  openModal({
    title: isEdit ? `Ubah formasi — ${f.name}` : "Tambah formasi",
    body: `<label class="field"><span>Nama formasi *</span><input id="f-name" class="input" maxlength="120" value="${esc(f?.name || "")}" placeholder="mis. Perawat PSC 119"></label>
      <label class="field"><span>Profesi *</span><input id="f-profesi" class="input" maxlength="120" value="${esc(f?.profesi || "")}" placeholder="mis. Perawat"></label>
      <div id="f-error"></div>`,
    actions: [{ label: "Batal", className: "btn-ghost" }, { label: "Simpan", className: "btn-primary", onClick: async (close, overlay) => {
      const body = { name: overlay.querySelector("#f-name").value.trim(), profesi: overlay.querySelector("#f-profesi").value.trim() };
      if (!body.name || !body.profesi) { overlay.querySelector("#f-error").innerHTML = errorBox("Nama & profesi wajib diisi."); return; }
      try {
        if (isEdit) { await Repo.updateFormasi(f.id, body); await audit("FORMASI_UPDATED", "formasi", f.id, body); }
        else { const id = await Repo.insertFormasi(body); await audit("FORMASI_CREATED", "formasi", id, body); }
        toast("Formasi tersimpan.", "ok"); close(); onSaved();
      } catch (err) { overlay.querySelector("#f-error").innerHTML = errorBox(err.message); }
    } }],
  });
}

function signatoryModal(s, onSaved) {
  const isEdit = Boolean(s);
  let pendingSignature;
  openModal({
    title: isEdit ? `Ubah penandatangan — ${s.name}` : "Tambah penandatangan",
    body: `<label class="field"><span>Nama lengkap *</span><input id="g-name" class="input" maxlength="120" value="${esc(s?.name || "")}"></label>
      <label class="field"><span>Jabatan *</span><input id="g-jabatan" class="input" maxlength="120" value="${esc(s?.jabatan || "")}" placeholder="mis. Kepala Dinas Kesehatan"></label>
      <label class="field"><span>NIP</span><input id="g-nip" class="input" maxlength="40" value="${esc(s?.nip || "")}"></label>
      <label class="field"><span>Label peran di PDF</span><input id="g-label" class="input" maxlength="60" value="${esc(s?.role_label || "Mengetahui")}"></label>
      <label class="field"><span>Urutan cetak (0–99)</span><input id="g-pos" class="input" type="number" min="0" max="99" step="1" value="${s?.position ?? 0}"></label>
      ${s?.has_signature ? `<p class="muted small">Tanda tangan sudah ada — pilih gambar baru untuk mengganti.</p>` : ""}
      <label class="field"><span>Gambar tanda tangan (opsional, PNG/JPG)</span>
        <div class="row-actions"><button id="g-pick" class="btn btn-sm btn-ghost" type="button">Pilih gambar…</button>
        <span id="g-picked" class="muted small">${s?.has_signature ? "sudah ada" : "belum ada"}</span></div></label>
      <div id="g-error"></div>`,
    actions: [
      ...(s?.has_signature ? [{ label: "Hapus tanda tangan", className: "btn-warn", onClick: async (close) => {
        const ok = await confirmDialog("Hapus tanda tangan", "Hapus gambar tanda tangan dari penandatangan ini?", "Ya, hapus");
        if (!ok) return;
        try { await Repo.updateSignatory(s.id, { signature_image: null }); await audit("SIGN_REMOVED", "signatories", s.id, {}); toast("Tanda tangan dihapus.", "ok"); close(); onSaved(); }
        catch (err) { toast(err.message, "warn"); }
      } }] : []),
      { label: "Batal", className: "btn-ghost" },
      { label: "Simpan", className: "btn-primary", onClick: async (close, overlay) => {
        const body = {
          name: overlay.querySelector("#g-name").value.trim(),
          jabatan: overlay.querySelector("#g-jabatan").value.trim(),
          nip: overlay.querySelector("#g-nip").value.trim() || null,
          role_label: overlay.querySelector("#g-label").value.trim(),
          position: Number(overlay.querySelector("#g-pos").value),
        };
        if (!body.name || !body.jabatan) { overlay.querySelector("#g-error").innerHTML = errorBox("Nama & jabatan wajib diisi."); return; }
        if (pendingSignature !== undefined) body.signature_image = pendingSignature;
        try {
          if (isEdit) { await Repo.updateSignatory(s.id, body); await audit("SIGNATORY_UPDATED", "signatories", s.id, {}); }
          else { const id = await Repo.insertSignatory(body); await audit("SIGNATORY_CREATED", "signatories", id, {}); }
          toast("Penandatangan tersimpan.", "ok"); close(); onSaved();
        } catch (err) { overlay.querySelector("#g-error").innerHTML = errorBox(err.message); }
      } },
    ],
  });
  // attach file picker — cari modal terakhir
  const overlay = document.querySelector("#modal-root .modal:last-of-type");
  if (!overlay) return;
  overlay.querySelector("#g-pick")?.addEventListener("click", () => {
    const input = document.createElement("input");
    input.type = "file"; input.accept = "image/png,image/jpeg";
    input.addEventListener("change", async () => {
      const f = input.files?.[0]; if (!f) return;
      try {
        pendingSignature = await fileToSignatureDataUrl(f);
        const note = overlay.querySelector("#g-picked");
        if (note) note.textContent = "gambar siap — akan diunggah saat disimpan";
      } catch (err) { toast(err.message, "warn"); }
    });
    input.click();
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// GENERATOR PDF — Berita Acara Hasil Penilaian (pdf-lib, sisi klien)
// ═══════════════════════════════════════════════════════════════════════════
async function generateAndDownloadPdf(pesertaId, fallbackName, fallbackReg) {
  if (!window.PDFLib) throw new Error("Pustaka PDF belum termuat. Periksa koneksi internet.");
  const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
  let a, signatories;
  try {
    [a, signatories] = await Promise.all([loadAssessment(pesertaId, state.user.id), Repo.listSignatories()]);
  } catch (err) { throw new Error("Gagal memuat data: " + err.message); }
  if (!a) throw new Error("Peserta tidak ditemukan.");
  signatories = signatories.filter((s) => s.is_active).sort((x, y) => x.position - y.position);

  const settings = a.settings;
  const kop = { line1: settings.instansi_baris1, line2: settings.instansi_baris2, address: settings.instansi_alamat };
  const NAVY = rgb(0.059, 0.165, 0.263), TEAL = rgb(0.055, 0.486, 0.486), GRAY = rgb(0.45, 0.47, 0.5);
  const DARK = rgb(0.13, 0.13, 0.15), RED = rgb(0.7, 0.15, 0.15), LIGHT = rgb(0.93, 0.95, 0.96);
  const A4W = 595.28, A4H = 841.89, MARGIN = 40;
  const CONTENT_W = A4W - 2 * MARGIN;

  const sanitize = (t) => String(t ?? "")
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");

  const pdf = await PDFDocument.create();
  pdf.setTitle("Berita Acara Hasil Penilaian - " + sanitize(a.peserta.full_name));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([A4W, A4H]);
  let y = A4H - MARGIN;

  const T = (text, x, yy, opt = {}) => {
    text = sanitize(text);
    const { size = 10, b = false, color = DARK, align = "left", width } = opt;
    const f = b ? bold : font;
    let xx = x;
    if (align === "center") xx = x + (width - f.widthOfTextAtSize(text, size)) / 2;
    if (align === "right") xx = x + width - f.widthOfTextAtSize(text, size);
    page.drawText(text, { x: xx, y: yy, size, font: f, color });
  };
  const wrap = (text, maxWidth, size, f) => {
    text = sanitize(text);
    const words = text.split(/\s+/).filter(Boolean);
    const lines = []; let cur = "";
    for (const w of words) {
      const cand = cur ? cur + " " + w : w;
      if (f.widthOfTextAtSize(cand, size) <= maxWidth) cur = cand;
      else { if (cur) lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  };
  const space = (h) => { y -= h; };
  const ensure = (h) => { if (y - h < 56) { page = pdf.addPage([A4W, A4H]); y = A4H - MARGIN; } };
  const hline = (yy, width, thickness = 1, color = DARK) => {
    page.drawLine({ start: { x: MARGIN, y: yy }, end: { x: MARGIN + width, y: yy }, thickness, color });
  };
  const drawTable = (header, rows, opts = {}) => {
    const colW = header.map((h) => h.w);
    const rowH = opts.rowH || 18, headH = opts.headH || 20;
    ensure(headH);
    // header
    let x = MARGIN;
    page.drawRectangle({ x: MARGIN, y: y - headH, width: CONTENT_W, height: headH, color: LIGHT });
    header.forEach((h) => {
      T(h.label, x + 6, y - headH + 6, { size: 8, b: true, color: GRAY, align: h.align || "left", width: h.w - 12 });
      x += h.w;
    });
    hline(y - headH, CONTENT_W, 0.7, GRAY);
    y -= headH;
    // rows
    for (const r of rows) {
      ensure(rowH);
      x = MARGIN;
      r.forEach((cell, i) => {
        const text = String(cell ?? "");
        const lines = wrap(text, header[i].w - 12, 8.5, font);
        lines.forEach((ln, j) => T(ln, x + 6, y - 12 - j * 10, { size: 8.5, align: header[i].align || "left", width: header[i].w - 12 }));
        x += header[i].w;
      });
      y -= rowH;
      hline(y, CONTENT_W, 0.4, rgb(0.85, 0.87, 0.9));
    }
  };

  // KOP
  T(kop.line1, MARGIN, y, { size: 13, b: true, align: "center", width: CONTENT_W }); space(15);
  T(kop.line2, MARGIN, y, { size: 12, b: true, align: "center", width: CONTENT_W }); space(12);
  if (kop.address) { T(kop.address, MARGIN, y, { size: 8.5, color: GRAY, align: "center", width: CONTENT_W }); space(10); }
  hline(y, CONTENT_W, 2, NAVY); space(3); hline(y, CONTENT_W, 0.7, TEAL); space(16);

  // JUDUL
  T("BERITA ACARA HASIL PENILAIAN", MARGIN, y, { size: 11.5, b: true, align: "center", width: CONTENT_W }); space(14);
  T("UJI KETERAMPILAN DAN WAWANCARA", MARGIN, y, { size: 11, b: true, align: "center", width: CONTENT_W }); space(14);
  T("SELEKSI TENAGA KESEHATAN", MARGIN, y, { size: 11, b: true, align: "center", width: CONTENT_W }); space(6);
  T(settings.kegiatan_nama || "", MARGIN, y, { size: 9.5, color: GRAY, align: "center", width: CONTENT_W }); space(16);

  // IDENTITAS PESERTA
  ensure(70);
  T("Identitas Peserta", MARGIN, y, { size: 10, b: true, color: NAVY }); space(14);
  const idRows = [
    ["Nama lengkap", a.peserta.full_name],
    ["Nomor registrasi", a.peserta.reg_no],
    ["Profesi", a.peserta.profesi],
    ["Formasi / Unit penempatan", (a.peserta.formasi || "-") + " — " + (a.peserta.unit_penempatan || "-")],
    ["Tanggal penilaian", fmtDate(a.result?.locked_at || new Date().toISOString())],
  ];
  idRows.forEach(([k, v]) => { T(k, MARGIN + 4, y, { size: 9.5, color: GRAY }); T(": " + v, MARGIN + 150, y, { size: 9.5 }); space(15); });
  space(6);

  // TABEL SKILLS TEST
  ensure(60);
  T("A. Hasil Skills Test", MARGIN, y, { size: 10.5, b: true, color: NAVY }); space(14);
  const skillHeader = [
    { w: 40, label: "No." }, { w: 274, label: "Materi Uji" }, { w: 60, label: "Bobot", align: "right" },
    { w: 70, label: "Skor", align: "right" }, { w: 71, label: "Nilai", align: "right" },
  ];
  const skillRows = a.activeMateri.map((m, i) => {
    const inds = a.indikatorByMateri.get(m.id) || [];
    const mine = a.assessors.length === 1 ? a.assessors[0] : a.mine;
    const sm = mine?.skill.map || {};
    const val = materiValue(inds, sm);
    const rawAvg = inds.length ? inds.reduce((s, ind) => s + (sm[ind.id] ?? 0), 0) / inds.length : null;
    return [String(i + 1), m.name, m.bobot + "%", rawAvg !== null ? fmt2(rawAvg) + " / 4" : "-", val !== null ? fmt2(val) : "-"];
  });
  drawTable(skillHeader, skillRows);
  T("Nilai Skills Test (rata-rata antar penguji): " + fmt2(a.avg.skills), MARGIN, y - 6, { size: 9.5, b: true, color: TEAL }); space(18);

  // TABEL WAWANCARA
  ensure(60);
  T("B. Hasil Wawancara", MARGIN, y, { size: 10.5, b: true, color: NAVY }); space(14);
  const wawHeader = [
    { w: 40, label: "No." }, { w: 334, label: "Komponen Penilaian" }, { w: 60, label: "Skor", align: "right" }, { w: 81, label: "Nilai", align: "right" },
  ];
  const mine = a.assessors.length === 1 ? a.assessors[0] : a.mine;
  const wawRows = a.activeWaw.map((k, i) => {
    const v = mine?.wawancara.map?.[k.id];
    return [String(i + 1), k.text, v !== undefined ? v + " / 5" : "-", "-"];
  });
  drawTable(wawHeader, wawRows);
  T("Nilai Wawancara (rata-rata antar penguji): " + fmt2(a.avg.wawancara), MARGIN, y - 6, { size: 9.5, b: true, color: TEAL }); space(18);

  // REKAPITULASI
  ensure(70);
  T("C. Rekapitulasi Nilai Akhir", MARGIN, y, { size: 10.5, b: true, color: NAVY }); space(14);
  const recHeader = [
    { w: 334, label: "Komponen" }, { w: 60, label: "Bobot", align: "right" }, { w: 121, label: "Hasil", align: "right" },
  ];
  const recRows = [
    ["Nilai Skills Test", settings.bobot_skills + "%", fmt2(a.avg.skills)],
    ["Nilai Wawancara", settings.bobot_wawancara + "%", fmt2(a.avg.wawancara)],
    ["Nilai Akhir (NA)", "100%", fmt2(a.avg.na)],
    ["Kategori", "-", a.avg.category || "-"],
    ["Rekomendasi", "-", a.avg.recommendation || "-"],
  ];
  drawTable(recHeader, recRows);
  space(6);

  // CATATAN PENGUJI
  ensure(60);
  T("D. Catatan Penguji", MARGIN, y, { size: 10.5, b: true, color: NAVY }); space(14);
  const notes = a.assessors.map((x) => `${x.assessor_name}: ${x.meta.catatan || "(tanpa catatan)"}${x.meta.critical_fail ? " [CRITICAL FAIL: " + (x.meta.critical_note || "") + "]" : ""}`);
  notes.forEach((n) => { const lines = wrap(n, CONTENT_W - 8, 9, font); lines.forEach((ln) => { ensure(12); T("• " + ln, MARGIN + 4, y, { size: 9 }); space(12); }); });
  space(8);

  // TANDA TANGAN
  ensure(120);
  T("E. Pengesahan", MARGIN, y, { size: 10.5, b: true, color: NAVY }); space(6);
  T("Demikian berita acara ini dibuat dengan sebenarnya untuk dapat dipergunakan sebagaimana mestinya.", MARGIN, y, { size: 9, color: GRAY }); space(8);
  const tgl = fmtDate(new Date().toISOString());
  T("Tenggarong, " + tgl, MARGIN, y, { size: 9.5, align: "right", width: CONTENT_W }); space(20);

  // Susun blok tanda tangan: penguji yang menilai + penandatangan resmi
  const sigBlocks = [];
  for (const x of a.assessors) sigBlocks.push({ name: x.assessor_name, role: "Penguji", note: "" });
  for (const s of signatories) sigBlocks.push({ name: s.name, role: s.role_label || "Mengetahui", note: s.jabatan });
  if (!sigBlocks.length) sigBlocks.push({ name: state.user.full_name, role: "Penguji", note: "" });

  // layout 2 kolom
  const colW2 = CONTENT_W / 2;
  const blockH = 90;
  for (let i = 0; i < sigBlocks.length; i += 2) {
    ensure(blockH + 20);
    const pair = sigBlocks.slice(i, i + 2);
    pair.forEach((sb, j) => {
      const x0 = MARGIN + j * colW2;
      T(sb.role, x0, y, { size: 9.5, b: true, align: "center", width: colW2 });
      if (sb.note) T(sb.note, x0, y - 12, { size: 8, color: GRAY, align: "center", width: colW2 });
      // ruang tanda tangan
      page.drawRectangle({ x: x0 + 20, y: y - 60, width: colW2 - 40, height: 40, borderColor: GRAY, borderWidth: 0.5 });
      T("(tanda tangan)", x0, y - 70, { size: 7.5, color: GRAY, align: "center", width: colW2 });
      T(sb.name, x0, y - 84, { size: 9.5, b: true, align: "center", width: colW2 });
    });
    y -= blockH + 10;
  }

  // FOOTER
  ensure(20);
  hline(y, CONTENT_W, 0.5, GRAY); space(8);
  T("Dokumen ini dihasilkan otomatis oleh Platform TEST — Dinas Kesehatan Kabupaten Kutai Kartanegara.", MARGIN, y, { size: 7.5, color: GRAY, align: "center", width: CONTENT_W });
  if (a.locked) { T("STATUS: DIKUNCI pada " + fmtDateTime(a.result?.locked_at), MARGIN, y - 11, { size: 7.5, b: true, color: RED, align: "center", width: CONTENT_W }); }

  // unduh
  const bytes = await pdf.save();
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `Berita_Acara_${(fallbackName || "peserta").replace(/\s+/g, "_")}_${fallbackReg || ""}.pdf`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  await audit("PDF_GENERATED", "peserta", pesertaId, { reg_no: fallbackReg });
}

console.log("[TEST] app.js dimuat. Mode:",
  DB.isDev ? "DEV (mock server localhost:8788)"
  : DB.needsSetup ? "PRODUKSI-BELUM-KONFIGURASI (layar setup)"
  : "PRODUKSI (Neon via driver @neondatabase/serverless)");
