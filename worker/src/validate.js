/** TEST - Validasi input ringan untuk API (semua endpoint memakai ini). */

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function bad(code, message) { return new ApiError(400, code, message); }

export function reqString(v, name, maxLen = 300, minLen = 1) {
  if (typeof v !== "string" || v.trim().length < minLen) {
    throw bad("VALIDATION", `${name} wajib diisi`);
  }
  if (v.length > maxLen) throw bad("VALIDATION", `${name} maksimal ${maxLen} karakter`);
  return v.trim();
}

export function optString(v, name, maxLen = 2000) {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw bad("VALIDATION", `${name} tidak valid`);
  const t = v.trim();
  if (t.length > maxLen) throw bad("VALIDATION", `${name} maksimal ${maxLen} karakter`);
  return t === "" ? null : t;
}

export function reqInt(v, name, min, max) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw bad("VALIDATION", `${name} harus bilangan bulat antara ${min} dan ${max}`);
  }
  return n;
}

export function reqEnum(v, name, values) {
  if (!values.includes(v)) throw bad("VALIDATION", `${name} harus salah satu dari: ${values.join(", ")}`);
  return v;
}

export function reqBool(v, name) {
  if (typeof v !== "boolean") throw bad("VALIDATION", `${name} harus boolean`);
  return v;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function optEmail(v, name) {
  const s = optString(v, name, 200);
  if (s && !EMAIL_RE.test(s)) throw bad("VALIDATION", `${name} format email tidak valid`);
  return s;
}

export function reqPassword(v, name = "Password") {
  const s = reqString(v, name, 100);
  if (s.length < 8) throw bad("VALIDATION", `${name} minimal 8 karakter`);
  if (s.length > 100) throw bad("VALIDATION", `${name} maksimal 100 karakter`);
  return s;
}

/** Data URL gambar tanda tangan (PNG/JPG) untuk PDF. */
export function optSignatureDataUrl(v, name = "Tanda tangan") {
  const s = optString(v, name, 400_000); // ~300KB base64
  if (!s) return null;
  if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=\s]+$/.test(s)) {
    throw bad("VALIDATION", `${name} harus data URL PNG/JPG`);
  }
  return s;
}

/** Baca body JSON dengan batas ukuran. */
export async function readJson(request, maxBytes = 1_000_000) {
  const raw = await request.text();
  if (raw.length > maxBytes) throw bad("PAYLOAD_TOO_LARGE", "Payload terlalu besar");
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new Error("bukan objek");
    }
    return obj;
  } catch {
    throw bad("VALIDATION", "Body harus JSON objek yang valid");
  }
}

/** Kartu skor dari client: { indikatorId: angka }. */
export function parseScoreMap(obj, min, max, name = "skor") {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    throw bad("VALIDATION", `${name} harus objek {id: nilai}`);
  }
  const out = {};
  for (const [id, val] of Object.entries(obj)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw bad("VALIDATION", "ID tidak valid");
    out[id] = reqInt(val, `Skor ${id}`, min, max);
    void min; void max;
  }
  return out;
}

export function uuid() {
  return crypto.randomUUID();
}

export function nowIso() {
  return new Date().toISOString();
}
