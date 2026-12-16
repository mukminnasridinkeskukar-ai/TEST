/**
 * TEST - Autentikasi: sesi cookie HttpOnly + PBKDF2-SHA256 (WebCrypto).
 * - Token sesi acak 256-bit; DB menyimpan SHA-256(token) saja.
 * - Cookie SameSite=Strict menahan CSRF lintas-situs; Origin diverifikasi di router.
 * - Akun nonaktif tidak bisa login & sesi aktifnya ditolak di setiap request.
 */
import { ApiError, uuid, nowIso } from "./validate.js";

const PBKDF2_ITERATIONS = 100_000;
const SESSION_COOKIE = "test_session";
const DEFAULT_SESSION_HOURS = 8;

const enc = new TextEncoder();

function bufToHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function hexToBuf(hex) {
  const a = new Uint8Array(hex.length / 2);
  for (let i = 0; i < a.length; i++) a[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return a;
}

export async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: hexToBuf(saltHex), iterations: PBKDF2_ITERATIONS },
    key, 256
  );
  return `pbkdf2:${PBKDF2_ITERATIONS}:${saltHex}:${bufToHex(bits)}`;
}

export async function makePasswordRecord(password) {
  const salt = bufToHex(crypto.getRandomValues(new Uint8Array(16)));
  return hashPassword(password, salt);
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, iterHex, saltHex, hashHex] = String(stored).split(":");
    if (scheme !== "pbkdf2") return false;
    const iterations = parseInt(iterHex, 10);
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: hexToBuf(saltHex), iterations },
      key, 256
    );
    const given = bufToHex(bits);
    if (given.length !== hashHex.length) return false;
    let diff = 0;
    for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ hashHex.charCodeAt(i);
    return diff === 0;
  } catch {
    return false;
  }
}

export async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return bufToHex(d);
}

// ── Cookie ──────────────────────────────────────────────────────────────────
export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Cookie sesi adaptif:
 * - HTTPS (produksi, Pages→Worker lintas origin): SameSite=None; Secure → cookie
 *   tetap terkirim pada fetch credentials:'include', ditahan CSRF oleh
 *   verifikasi Origin + header kustom X-TEST-CSRF di router.
 * - HTTP (dev/localhost/LAN): SameSite=Strict (satu origin, cukup Strict).
 */
export function buildSessionCookie(request, token, maxAgeSec) {
  const secure = new URL(request.url).protocol === "https:";
  const sameSite = secure ? "None" : "Strict";
  return `test_session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${maxAgeSec}` +
    `; SameSite=${sameSite}${secure ? "; Secure" : ""}`;
}
export function buildClearCookie() {
  return `test_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict`;
}
export function sessionTokenFrom(request) {
  return parseCookies(request.headers.get("cookie") || "")[SESSION_COOKIE] || null;
}

// ── Sesi ────────────────────────────────────────────────────────────────────
export async function createSession(env, user, request) {
  const token = bufToHex(crypto.getRandomValues(new Uint8Array(32)));
  const hours = Number((await env.store.getSetting(env, "sesi_kedaluwarsa_jam")) ?? DEFAULT_SESSION_HOURS) || 8;
  const expires = new Date(Date.now() + hours * 3600_000).toISOString();
  await env.db.query(
    `INSERT INTO sessions (id, user_id, token_hash, ip, user_agent, created_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [uuid(), user.id, await sha256Hex(token), ipOf(request),
     (request.headers.get("user-agent") || "").slice(0, 200), nowIso(), expires]
  );
  return { token, maxAge: hours * 3600 };
}

export async function deleteSession(env, token) {
  if (!token) return;
  await env.db.query("DELETE FROM sessions WHERE token_hash = $1", [await sha256Hex(token)]);
}

/** Validasi token → { user, session } atau null. Akun nonaktif = null. */
export async function sessionFromToken(env, token) {
  if (!token) return null;
  const { rows } = await env.db.query(
    `SELECT s.id AS session_id, s.expires_at, u.id, u.username, u.email, u.full_name,
            u.nip, u.role, u.is_active, u.must_change_password, u.signature_image
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1`,
    [await sha256Hex(token)]
  );
  const row = rows[0];
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  if (!row.is_active) return null;
  return {
    user: {
      id: row.id, username: row.username, email: row.email, full_name: row.full_name,
      nip: row.nip, role: row.role, must_change_password: row.must_change_password,
      has_signature: Boolean(row.signature_image),
    },
    sessionId: row.session_id,
  };
}

function ipOf(request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    ""
  ).slice(0, 60);
}

export function requireAuth(ctx) {
  if (!ctx.user) throw new ApiError(401, "UNAUTHORIZED", "Login diperlukan");
  return ctx.user;
}
export function requireRole(ctx, ...roles) {
  const u = requireAuth(ctx);
  if (!roles.includes(u.role)) {
    throw new ApiError(403, "FORBIDDEN", "Akses ditolak untuk peran Anda");
  }
  return u;
}
