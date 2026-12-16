/**
 * TEST - Router API. Semua pembatasan peran ditegakkan DI SINI (backend),
 * bukan hanya di menu frontend. Cookie SameSite=Strict + verifikasi Origin
 * untuk mutasi (anti CSRF). Semua jawaban memakai header keamanan.
 */
import { sessionTokenFrom, sessionFromToken } from "./auth.js";
import { ApiError } from "./validate.js";
import { json, corsHeaders, originAllowed } from "./respond.js";
import { authRoutes } from "./routes/auth.js";
import { adminRoutes } from "./routes/admin.js";
import { assessorRoutes } from "./routes/assessor.js";
import { pdfRoutes } from "./routes/pdf.js";

const ROUTES = [...authRoutes, ...adminRoutes, ...assessorRoutes, ...pdfRoutes];

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  try {
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    // Autentikasi berbasis sesi (cookie HttpOnly)
    let user = null, sessionId = null;
    const token = sessionTokenFrom(request);
    if (token) {
      const ctxSession = await sessionFromToken(env, token);
      if (ctxSession) { user = ctxSession.user; sessionId = ctxSession.sessionId; }
    }

    for (const route of ROUTES) {
      if (route.method !== method) continue;
      const m = url.pathname.match(route.re);
      if (!m) continue;

      // Otorisasi peran DI BACKEND
      if (route.roles) {
        if (!user) throw new ApiError(401, "UNAUTHORIZED", "Login diperlukan");
        if (!route.roles.includes(user.role)) {
          throw new ApiError(403, "FORBIDDEN", "Akses ditolak untuk peran Anda");
        }
        // Paksa ganti password sebelum aktivitas lain
        if (user.must_change_password && !route.allowWhenMustChange) {
          throw new ApiError(403, "MUST_CHANGE_PASSWORD",
            "Ganti password Anda terlebih dahulu sebelum melanjutkan");
        }
      }
      // Anti CSRF: Origin pada request mutasi harus terdaftar
      if (method !== "GET" && !originAllowed(request, env)) {
        throw new ApiError(403, "CSRF", "Origin tidak diizinkan");
      }
      // Anti CSRF lapis 2: request mutasi terautentikasi wajib membawa header
      // kustom (tidak bisa dibuat penyerang lintas-situs tanpa izin CORS).
      if (user && method !== "GET" && request.headers.get("x-test-csrf") !== "1") {
        throw new ApiError(403, "CSRF", "Header keamanan tidak lengkap. Muat ulang halaman.");
      }

      const ctx = { request, env, url, user, sessionId, ip: ipOf(request), token };
      const params = m.slice(1).map(decodeURIComponent);
      const body = route.json ? await readJsonSafe(request) : null;
      const res = await route.handler(ctx, ...params, body);
      if (res instanceof Response) return res;
      return json(request, env, res, 200);
    }
    return json(request, env, { error: "NOT_FOUND" }, 404);
  } catch (err) {
    if (err instanceof ApiError) {
      return json(request, env, { error: err.code, message: err.message }, err.status);
    }
    // Unique violation → konflik data
    if (err && /duplicate key|unique constraint/i.test(String(err.message))) {
      return json(request, env, { error: "CONFLICT", message: "Data sudah ada (username/no. registrasi duplikat)" }, 409);
    }
    console.error("[API]", method, url.pathname, err);
    return json(request, env, { error: "INTERNAL", message: "Terjadi kesalahan internal" }, 500);
  }
}

async function readJsonSafe(request) {
  try {
    const raw = await request.text();
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, "VALIDATION", "Body JSON tidak valid");
  }
}

function ipOf(request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    ""
  ).slice(0, 60);
}
