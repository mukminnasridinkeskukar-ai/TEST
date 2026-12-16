/**
 * TEST - Route auth & publik: bootstrap superadmin pertama, login, logout,
 * profil sesi, ganti password, config publik, dashboard.
 */
import * as store from "../store.js";
import {
  makePasswordRecord, verifyPassword, createSession, deleteSession,
  buildSessionCookie, buildClearCookie, sessionTokenFrom,
} from "../auth.js";
import { dashboardStats } from "../service.js";
import { json } from "../respond.js";
import { ApiError, reqString, optEmail, reqPassword, readJson } from "../validate.js";

export const authRoutes = [
  // ── Bootstrap superadmin pertama (sekali pakai, butuh token setup) ──
  {
    method: "POST", re: /^\/api\/bootstrap$/, roles: null, json: true,
    handler: async (ctx, body) => {
      const token = reqString(body.token, "Token setup", 200);
      if (!ctx.env.BOOTSTRAP_TOKEN || token !== ctx.env.BOOTSTRAP_TOKEN) {
        await store.writeAudit(ctx.env, { action: "BOOTSTRAP_FAILED", ip: ctx.ip });
        throw new ApiError(403, "FORBIDDEN", "Token setup tidak valid");
      }
      if (await store.anySuperadminExists(ctx.env)) {
        throw new ApiError(409, "CONFLICT", "Superadmin sudah ada. Gunakan akun yang ada.");
      }
      const username = reqString(body.username, "Username", 60);
      const password = reqPassword(body.password);
      const fullName = reqString(body.full_name, "Nama lengkap", 120);
      const email = optEmail(body.email, "Email");
      const id = crypto.randomUUID();
      await store.insertUser(ctx.env, {
        id, username, email, password_hash: await makePasswordRecord(password),
        full_name: fullName, nip: null, role: "superadmin",
        is_active: true, must_change_password: false,
      });
      await store.writeAudit(ctx.env, {
        actor_id: id, actor_name: fullName, action: "BOOTSTRAP",
        entity: "users", entity_id: id, ip: ctx.ip,
        details: { message: "Akun superadmin pertama dibuat" },
      });
      return { ok: true, message: "Superadmin berhasil dibuat. Silakan login." };
    },
  },

  // ── Config publik untuk halaman login ──
  {
    method: "GET", re: /^\/api\/public\/config$/, roles: null,
    handler: async (ctx) => {
      const s = await store.getSettings(ctx.env);
      return {
        instansi_baris1: s.instansi_baris1 || "",
        instansi_baris2: s.instansi_baris2 || "",
        kegiatan_nama: s.kegiatan_nama || "",
      };
    },
  },

  // ── Login ──
  {
    method: "POST", re: /^\/api\/auth\/login$/, roles: null, json: true,
    handler: async (ctx, body) => {
      const login = reqString(body.login, "Username/email", 120);
      const password = reqString(body.password, "Password", 100);
      const user = await store.findUserByLogin(ctx.env, login);

      const fail = async (status, code, message) => {
        await store.writeAudit(ctx.env, {
          actor_id: user?.id ?? null, actor_name: user?.full_name ?? login,
          action: "LOGIN_FAILED", entity: "auth", details: { login, code }, ip: ctx.ip,
        });
        throw new ApiError(status, code, message);
      };

      if (!user) await fail(401, "BAD_CREDENTIALS", "Username/email atau password salah");
      if (!user.is_active) await fail(403, "ACCOUNT_DISABLED", "Akun dinonaktifkan. Hubungi superadmin.");
      if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
        await fail(429, "LOCKED", "Akun terkunci sementara karena percobaan gagal berulang. Coba beberapa menit lagi.");
      }
      if (!(await verifyPassword(password, user.password_hash))) {
        const attempts = (user.failed_attempts || 0) + 1;
        const patch = { failed_attempts: attempts };
        if (attempts >= 5) patch.locked_until = new Date(Date.now() + 15 * 60_000).toISOString();
        await store.updateUser(ctx.env, user.id, patch);
        if (attempts >= 5) {
          await fail(429, "LOCKED", "Password salah 5 kali. Akun terkunci sementara (15 menit).");
        }
        await fail(401, "BAD_CREDENTIALS", "Username/email atau password salah");
      }

      await store.updateUser(ctx.env, user.id, { failed_attempts: 0, locked_until: null });
      await store.purgeExpiredSessions(ctx.env);
      const { token, maxAge } = await createSession(ctx.env, user, ctx.request);
      await store.writeAudit(ctx.env, {
        actor_id: user.id, actor_name: user.full_name, action: "LOGIN_SUCCESS",
        entity: "auth", details: { role: user.role }, ip: ctx.ip,
      });
      return json(ctx.request, ctx.env, {
        user: {
          id: user.id, username: user.username, full_name: user.full_name,
          role: user.role, must_change_password: user.must_change_password,
        },
      }, 200, { "Set-Cookie": buildSessionCookie(ctx.request, token, maxAge) });
    },
  },

  // ── Logout ──
  {
    method: "POST", re: /^\/api\/auth\/logout$/, roles: null,
    handler: async (ctx) => {
      if (ctx.user) {
        await store.writeAudit(ctx.env, {
          actor_id: ctx.user.id, actor_name: ctx.user.full_name,
          action: "LOGOUT", entity: "auth", ip: ctx.ip,
        });
      }
      await deleteSession(ctx.env, sessionTokenFrom(ctx.request));
      return json(ctx.request, ctx.env, { ok: true }, 200, { "Set-Cookie": buildClearCookie() });
    },
  },

  // ── Sesi saat ini ──
  {
    method: "GET", re: /^\/api\/auth\/me$/, roles: null, allowWhenMustChange: true,
    handler: async (ctx) => ({ user: ctx.user }),
  },

  // ── Ganti password (sendiri) ──
  {
    method: "POST", re: /^\/api\/auth\/change-password$/, roles: ["superadmin", "assessor"],
    allowWhenMustChange: true, json: true,
    handler: async (ctx, body) => {
      const oldP = reqString(body.old_password, "Password lama", 100);
      const newP = reqPassword(body.new_password, "Password baru");
      const row = await store.getUserById(ctx.env, ctx.user.id);
      if (!(await verifyPassword(oldP, row.password_hash))) {
        throw new ApiError(401, "BAD_CREDENTIALS", "Password lama salah");
      }
      await store.updateUser(ctx.env, ctx.user.id, {
        password_hash: await makePasswordRecord(newP),
        must_change_password: false,
      });
      await store.deleteSessionsOfUser(ctx.env, ctx.user.id);
      const { token, maxAge } = await createSession(ctx.env, { id: ctx.user.id }, ctx.request);
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name,
        action: "PASSWORD_CHANGED", entity: "users", entity_id: ctx.user.id, ip: ctx.ip,
      });
      return json(ctx.request, ctx.env, { ok: true }, 200,
        { "Set-Cookie": buildSessionCookie(ctx.request, token, maxAge) });
    },
  },

  // ── Dashboard (peran-sadar) ──
  {
    method: "GET", re: /^\/api\/dashboard$/, roles: ["superadmin", "assessor"],
    handler: async (ctx) => dashboardStats(ctx.env, ctx.user),
  },
];
