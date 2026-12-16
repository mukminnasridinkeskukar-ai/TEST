/** TEST - Klien API frontend. Cookie sesi HttpOnly + header anti-CSRF. */

const BASE = (window.TEST_CONFIG && window.TEST_CONFIG.API_BASE) || "";
const TIMEOUT_MS = 15000;

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

export function isOfflineError(err) {
  return err instanceof ApiError && (err.code === "NETWORK" || err.code === "TIMEOUT");
}

async function request(method, path, body, opts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || TIMEOUT_MS);
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: "include",
      signal: controller.signal,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(method !== "GET" ? { "x-test-csrf": "1" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === "AbortError") throw new ApiError(0, "TIMEOUT", "Koneksi lambat/terputus. Perubahan belum tersimpan — akan dicoba lagi otomatis.");
    throw new ApiError(0, "NETWORK", "Tidak ada koneksi ke server. Perubahan ditahan dan dicoba ulang otomatis.");
  }
  clearTimeout(timer);

  if (res.status === 401 && !path.startsWith("/api/auth/") && !path.startsWith("/api/public/") && !opts.noRedirect) {
    document.dispatchEvent(new CustomEvent("test:unauthorized"));
  }
  let json = null;
  const text = await res.text();
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  if (!res.ok) {
    throw new ApiError(res.status, json?.error || "ERROR", json?.message || "Terjadi kesalahan");
  }
  return json;
}

export const api = {
  get: (path, opts) => request("GET", path, undefined, opts),
  post: (path, body, opts) => request("POST", path, body, opts),
  put: (path, body, opts) => request("PUT", path, body, opts),

  /** Unduh PDF hasil penilaian sebagai file (fetch + blob agar cookie terkirim). */
  async downloadPdf(pesertaId, filename) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    let res;
    try {
      res = await fetch(`${BASE}/api/pdf/${encodeURIComponent(pesertaId)}`, {
        credentials: "include", signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      throw new ApiError(0, "NETWORK", "Tidak dapat menghubungi server untuk unduh PDF");
    }
    clearTimeout(timer);
    if (!res.ok) {
      let msg = "Gagal mengunduh PDF";
      try { const j = await res.json(); msg = j.message || msg; } catch { /* abaikan */ }
      throw new ApiError(res.status, "PDF", msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename || `Berita_Acara_Hasil_Penilaian_${pesertaId}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  },
};
