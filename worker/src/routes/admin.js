/**
 * TEST - Route SUPERADMIN: users, peserta, formasi, settings, instrumen,
 * hasil penilaian + kunci/koreksi, rekapitulasi, audit log, penandatangan.
 * Semua endpoint di sini otomatis ditolak (403) untuk akun tim rekrutmen.
 */
import * as store from "../store.js";
import { loadAssessment, getActiveSettings, deriveStatus } from "../service.js";
import { makePasswordRecord } from "../auth.js";
import { json } from "../respond.js";
import {
  ApiError, uuid, nowIso, reqString, optString, optEmail, reqInt, reqEnum,
  reqBool, optSignatureDataUrl, readJson, reqPassword,
} from "../validate.js";

const ROLES = ["superadmin", "assessor"];
const REKOMENDASI = [
  "Direkomendasikan",
  "Direkomendasikan dengan pertimbangan",
  "Tidak direkomendasikan",
];

function randomTempPassword() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => abc[b % abc.length]).join("") + "!7A";
}

export const adminRoutes = [

  // ══ USERS ═══════════════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/users$/, roles: ["superadmin"],
    handler: async (ctx) => ({ users: await store.listUsers(ctx.env) }),
  },
  {
    method: "POST", re: /^\/api\/admin\/users$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const username = reqString(body.username, "Username", 60);
      if (!/^[a-zA-Z0-9._-]+$/.test(username)) throw new ApiError(400, "VALIDATION", "Username hanya huruf, angka, titik, garis");
      const password = reqPassword(body.password);
      const fullName = reqString(body.full_name, "Nama lengkap", 120);
      const email = optEmail(body.email, "Email");
      const nip = optString(body.nip, "NIP", 40);
      const role = reqEnum(body.role, "Peran", ROLES);
      const id = uuid();
      await store.insertUser(ctx.env, {
        id, username, email, password_hash: await makePasswordRecord(password),
        full_name: fullName, nip, role, is_active: true, must_change_password: true,
      });
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "USER_CREATED",
        entity: "users", entity_id: id, details: { username, role }, ip: ctx.ip,
      });
      return { ok: true, id };
    },
  },
  {
    method: "PUT", re: /^\/api\/admin\/users\/([^/]+)$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const existing = await store.getUserById(ctx.env, id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Akun tidak ditemukan");
      const fields = {};
      if (body.full_name !== undefined) fields.full_name = reqString(body.full_name, "Nama lengkap", 120);
      if (body.email !== undefined) fields.email = optEmail(body.email, "Email");
      if (body.nip !== undefined) fields.nip = optString(body.nip, "NIP", 40);
      if (body.role !== undefined) {
        fields.role = reqEnum(body.role, "Peran", ROLES);
        if (existing.role === "superadmin" && fields.role !== "superadmin" &&
            (await store.countActiveSuperadmins(ctx.env, id)) === 0) {
          throw new ApiError(409, "CONFLICT", "Minimal harus ada satu superadmin aktif");
        }
      }
      if (Object.keys(fields).length) {
        await store.updateUser(ctx.env, id, fields);
        await store.writeAudit(ctx.env, {
          actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "USER_UPDATED",
          entity: "users", entity_id: id,
          details: { before: { role: existing.role, full_name: existing.full_name }, after: fields }, ip: ctx.ip,
        });
      }
      return { ok: true };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/users\/([^/]+)\/set-active$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const active = reqBool(body.is_active, "is_active");
      const existing = await store.getUserById(ctx.env, id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Akun tidak ditemukan");
      if (existing.role === "superadmin" && !active &&
          (await store.countActiveSuperadmins(ctx.env, id)) === 0) {
        throw new ApiError(409, "CONFLICT", "Minimal harus ada satu superadmin aktif");
      }
      await store.updateUser(ctx.env, id, { is_active: active, failed_attempts: 0, locked_until: null });
      if (!active) await store.deleteSessionsOfUser(ctx.env, id);
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: active ? "USER_ACTIVATED" : "USER_DEACTIVATED",
        entity: "users", entity_id: id, details: { username: existing.username }, ip: ctx.ip,
      });
      return { ok: true };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/users\/([^/]+)\/reset-password$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id) => {
      const existing = await store.getUserById(ctx.env, id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Akun tidak ditemukan");
      const tempPassword = randomTempPassword();
      await store.updateUser(ctx.env, id, {
        password_hash: await makePasswordRecord(tempPassword),
        must_change_password: true, failed_attempts: 0, locked_until: null,
      });
      await store.deleteSessionsOfUser(ctx.env, id);
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "USER_PASSWORD_RESET",
        entity: "users", entity_id: id,
        details: { username: existing.username, note: "Password sementara dibuat, tidak dicatat di audit" }, ip: ctx.ip,
      });
      // Password sementara HANYA dikembalikan sekali di respons ini, tidak pernah disimpan teks biasa
      return { ok: true, temp_password: tempPassword };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/users\/([^/]+)\/signature$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const existing = await store.getUserById(ctx.env, id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Akun tidak ditemukan");
      const img = optSignatureDataUrl(body.signature_image, "Gambar tanda tangan");
      await store.updateUser(ctx.env, id, { signature_image: img });
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "SIGNATURE_UPLOADED",
        entity: "users", entity_id: id, details: { username: existing.username, removed: !img }, ip: ctx.ip,
      });
      return { ok: true };
    },
  },

  // ══ FORMASI ══════════════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/formasi$/, roles: ["superadmin"],
    handler: async (ctx) => ({ formasi: await store.listFormasi(ctx.env, true) }),
  },
  {
    method: "POST", re: /^\/api\/admin\/formasi$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const name = reqString(body.name, "Nama formasi", 120);
      const profesi = reqString(body.profesi, "Profesi", 120);
      const id = uuid();
      await store.insertFormasi(ctx.env, { id, name, profesi });
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "FORMASI_CREATED",
        entity: "formasi", entity_id: id, details: { name, profesi }, ip: ctx.ip,
      });
      return { ok: true, id };
    },
  },
  {
    method: "PUT", re: /^\/api\/admin\/formasi\/([^/]+)$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const fields = {};
      if (body.name !== undefined) fields.name = reqString(body.name, "Nama formasi", 120);
      if (body.profesi !== undefined) fields.profesi = reqString(body.profesi, "Profesi", 120);
      if (body.is_active !== undefined) fields.is_active = reqBool(body.is_active, "is_active");
      if (!Object.keys(fields).length) throw new ApiError(400, "VALIDATION", "Tidak ada perubahan");
      await store.updateFormasi(ctx.env, id, fields);
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "FORMASI_UPDATED",
        entity: "formasi", entity_id: id, details: fields, ip: ctx.ip,
      });
      return { ok: true };
    },
  },

  // ══ PESERTA ══════════════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/peserta$/, roles: ["superadmin"],
    handler: async (ctx) => {
      const q = ctx.url.searchParams.get("q") || undefined;
      const profesi = ctx.url.searchParams.get("profesi") || undefined;
      const formasi = ctx.url.searchParams.get("formasi") || undefined;
      const rows = await store.listPeserta(ctx.env, { q, profesi, formasi, includeInactive: true });
      return { peserta: rows };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/peserta$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const regNo = reqString(body.reg_no, "Nomor registrasi", 40);
      const fullName = reqString(body.full_name, "Nama lengkap", 120);
      const profesi = reqString(body.profesi, "Profesi", 120);
      const formasi = optString(body.formasi, "Formasi", 120);
      const unit = optString(body.unit_penempatan, "Unit penempatan", 120);
      if (await store.regNoExists(ctx.env, regNo)) {
        throw new ApiError(409, "CONFLICT", "Nomor registrasi sudah dipakai");
      }
      const id = uuid();
      await store.insertPeserta(ctx.env, {
        id, reg_no: regNo, full_name: fullName, profesi, formasi,
        unit_penempatan: unit, created_by: ctx.user.id,
      });
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "PESERTA_CREATED",
        entity: "peserta", entity_id: id, details: { reg_no: regNo, full_name: fullName }, ip: ctx.ip,
      });
      return { ok: true, id };
    },
  },
  {
    method: "PUT", re: /^\/api\/admin\/peserta\/([^/]+)$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const existing = await store.getPeserta(ctx.env, id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
      const fields = {};
      if (body.full_name !== undefined) fields.full_name = reqString(body.full_name, "Nama lengkap", 120);
      if (body.profesi !== undefined) fields.profesi = reqString(body.profesi, "Profesi", 120);
      if (body.formasi !== undefined) fields.formasi = optString(body.formasi, "Formasi", 120);
      if (body.unit_penempatan !== undefined) fields.unit_penempatan = optString(body.unit_penempatan, "Unit penempatan", 120);
      if (body.reg_no !== undefined) {
        const regNo = reqString(body.reg_no, "Nomor registrasi", 40);
        if (await store.regNoExists(ctx.env, regNo, id)) throw new ApiError(409, "CONFLICT", "Nomor registrasi sudah dipakai");
        fields.reg_no = regNo;
      }
      if (body.is_active !== undefined) {
        const active = reqBool(body.is_active, "is_active");
        fields.is_active = active;
        if (!active) {
          // Nonaktifkan → hapus sesi penilaian terkait tidak ada; hasil tetap tersimpan
          await store.writeAudit(ctx.env, {
            actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "PESERTA_DEACTIVATED",
            entity: "peserta", entity_id: id, details: { reg_no: existing.reg_no }, ip: ctx.ip,
          });
        }
      }
      if (Object.keys(fields).length) {
        await store.updatePeserta(ctx.env, id, fields);
        await store.writeAudit(ctx.env, {
          actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "PESERTA_UPDATED",
          entity: "peserta", entity_id: id, details: { before: { reg_no: existing.reg_no }, after: fields }, ip: ctx.ip,
        });
      }
      return { ok: true };
    },
  },

  // ══ PENGATURAN ═══════════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/settings$/, roles: ["superadmin"],
    handler: async (ctx) => ({ settings: await store.getSettings(ctx.env) }),
  },
  {
    method: "PUT", re: /^\/api\/admin\/settings$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const ALLOWED = new Set([
        "instansi_baris1", "instansi_baris2", "instansi_alamat", "kegiatan_nama",
        "bobot_skills", "bobot_wawancara", "required_assessors",
        "kategori", "rekomendasi_rules", "sesi_kedaluwarsa_jam",
      ]);
      const before = await store.getSettings(ctx.env);
      const applied = {};
      for (const [k, v] of Object.entries(body)) {
        if (!ALLOWED.has(k)) throw new ApiError(400, "VALIDATION", `Kunci pengaturan tidak dikenal: ${k}`);
        if (k === "bobot_skills" || k === "bobot_wawancara") {
          reqInt(v, k, 0, 100);
        }
        if (k === "required_assessors") reqInt(v, k, 1, 10);
        if (k === "sesi_kedaluwarsa_jam") reqInt(v, k, 1, 72);
        if (k === "instansi_baris1" || k === "instansi_baris2" || k === "kegiatan_nama") {
          reqString(v, k, 150);
        }
        if (k === "instansi_alamat") optString(v, k, 250);
        if (k === "kategori") {
          if (!Array.isArray(v) || v.length < 1) throw new ApiError(400, "VALIDATION", "kategori harus array non-kosong");
          const mins = [];
          for (const c of v) {
            if (typeof c.label !== "string" || !c.label.trim()) throw new ApiError(400, "VALIDATION", "kategori label tidak valid");
            const mn = Number(c.min);
            if (!Number.isFinite(mn) || mn < 0 || mn > 100) throw new ApiError(400, "VALIDATION", "kategori min harus 0-100");
            mins.push(mn);
          }
          for (let i = 1; i < mins.length; i++) {
            if (mins[i] >= mins[i - 1]) throw new ApiError(400, "VALIDATION", "kategori harus terurut menurun (dari ambang tertinggi)");
          }
        }
        if (k === "rekomendasi_rules") {
          if (typeof v !== "object" || v === null) throw new ApiError(400, "VALIDATION", "rekomendasi_rules harus objek");
          if (v.critical_fail_policy && !["force_not_recommended", "record_only"].includes(v.critical_fail_policy)) {
            throw new ApiError(400, "VALIDATION", "critical_fail_policy tidak valid");
          }
          const a = Number(v.sangat_baik_min ?? 85), b = Number(v.pertimbangan_min ?? 65);
          if (!(a > b)) throw new ApiError(400, "VALIDATION", "sangat_baik_min harus lebih besar dari pertimbangan_min");
        }
        applied[k] = v;
      }
      if ((applied.bobot_skills ?? before.bobot_skills) +
          (applied.bobot_wawancara ?? before.bobot_wawancara) !== 100) {
        throw new ApiError(400, "VALIDATION", "Total bobot skills + wawancara harus tepat 100");
      }
      for (const [k, v] of Object.entries(applied)) {
        await store.putSetting(ctx.env, k, v, ctx.user.id);
      }
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "SETTINGS_UPDATED",
        entity: "settings", details: { keys: Object.keys(applied), before, after: applied }, ip: ctx.ip,
      });
      return { ok: true, settings: await store.getSettings(ctx.env) };
    },
  },

  // ══ INSTRUMEN ════════════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/instruments$/, roles: ["superadmin"],
    handler: async (ctx) => {
      const skill = await store.getSkillInstrument(ctx.env, true);
      const wawancara = await store.getWawancaraInstrument(ctx.env, true);
      const bobotTotal = await store.instrumentBobotSum(ctx.env);
      return { skill, wawancara, bobot_total: bobotTotal };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/instruments\/skill-materi$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const name = reqString(body.name, "Nama materi", 150);
      const bobot = reqInt(body.bobot, "Bobot", 0, 100);
      const position = reqInt(body.position ?? 99, "Posisi", 0, 999);
      const id = uuid();
      await store.insertSkillMateri(ctx.env, { id, name, bobot, position });
      await auditInstrumen(ctx, "INSTRUMENT_UPDATED", "skill_materi", id, { created: { name, bobot } });
      return { ok: true, id };
    },
  },
  {
    method: "PUT", re: /^\/api\/admin\/instruments\/skill-materi\/([^/]+)$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const existing = await store.getMateri(ctx.env, id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Materi tidak ditemukan");
      const fields = {};
      if (body.name !== undefined) fields.name = reqString(body.name, "Nama materi", 150);
      if (body.bobot !== undefined) fields.bobot = reqInt(body.bobot, "Bobot", 0, 100);
      if (body.position !== undefined) fields.position = reqInt(body.position, "Posisi", 0, 999);
      if (body.is_active !== undefined) fields.is_active = reqBool(body.is_active, "is_active");
      if (!Object.keys(fields).length) throw new ApiError(400, "VALIDATION", "Tidak ada perubahan");
      await store.updateSkillMateri(ctx.env, id, fields);
      await auditInstrumen(ctx, "INSTRUMENT_UPDATED", "skill_materi", id,
        { before: { name: existing.name, bobot: existing.bobot }, after: fields });
      return { ok: true };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/instruments\/skill-indikator$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const materiId = reqString(body.materi_id, "materi_id", 64);
      const materi = await store.getMateri(ctx.env, materiId);
      if (!materi) throw new ApiError(404, "NOT_FOUND", "Materi tidak ditemukan");
      const text = reqString(body.text, "Teks indikator", 400);
      const position = reqInt(body.position ?? 99, "Posisi", 0, 999);
      const isCritical = body.is_critical === true;
      const id = uuid();
      await store.insertIndikator(ctx.env, { id, materi_id: materiId, text, position, is_critical: isCritical });
      await auditInstrumen(ctx, "INSTRUMENT_UPDATED", "skill_indikator", id, { created: { text, is_critical: isCritical, materi: materi.name } });
      return { ok: true, id };
    },
  },
  {
    method: "PUT", re: /^\/api\/admin\/instruments\/skill-indikator\/([^/]+)$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const existing = await store.getIndikator(ctx.env, id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Indikator tidak ditemukan");
      const fields = {};
      if (body.text !== undefined) fields.text = reqString(body.text, "Teks indikator", 400);
      if (body.is_critical !== undefined) fields.is_critical = reqBool(body.is_critical, "is_critical");
      if (body.position !== undefined) fields.position = reqInt(body.position, "Posisi", 0, 999);
      if (body.is_active !== undefined) fields.is_active = reqBool(body.is_active, "is_active");
      if (!Object.keys(fields).length) throw new ApiError(400, "VALIDATION", "Tidak ada perubahan");
      await store.updateIndikator(ctx.env, id, fields);
      await auditInstrumen(ctx, "INSTRUMENT_UPDATED", "skill_indikator", id, { after: fields });
      return { ok: true };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/instruments\/wawancara$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const text = reqString(body.text, "Teks komponen", 300);
      const position = reqInt(body.position ?? 99, "Posisi", 0, 999);
      const id = uuid();
      await store.insertKomponen(ctx.env, { id, text, position });
      await auditInstrumen(ctx, "INSTRUMENT_UPDATED", "wawancara_komponen", id, { created: { text } });
      return { ok: true, id };
    },
  },
  {
    method: "PUT", re: /^\/api\/admin\/instruments\/wawancara\/([^/]+)$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const existing = await store.getKomponen(ctx.env, id);
      if (!existing) throw new ApiError(404, "NOT_FOUND", "Komponen tidak ditemukan");
      const fields = {};
      if (body.text !== undefined) fields.text = reqString(body.text, "Teks komponen", 300);
      if (body.position !== undefined) fields.position = reqInt(body.position, "Posisi", 0, 999);
      if (body.is_active !== undefined) fields.is_active = reqBool(body.is_active, "is_active");
      if (!Object.keys(fields).length) throw new ApiError(400, "VALIDATION", "Tidak ada perubahan");
      await store.updateKomponen(ctx.env, id, fields);
      await auditInstrumen(ctx, "INSTRUMENT_UPDATED", "wawancara_komponen", id, { after: fields });
      return { ok: true };
    },
  },

  // ══ HASIL PENILAIAN ══════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/results$/, roles: ["superadmin"],
    handler: async (ctx) => {
      const q = ctx.url.searchParams.get("q") || undefined;
      const rows = await store.listPeserta(ctx.env, { q, includeInactive: true });
      const out = [];
      for (const p of rows) {
        const a = await loadAssessment(ctx.env, p.id);
        out.push(resultSummary(p, a));
      }
      return { results: out };
    },
  },
  {
    method: "GET", re: /^\/api\/admin\/results\/([^/]+)$/, roles: ["superadmin"],
    handler: async (ctx, pesertaId) => {
      const a = await loadAssessment(ctx.env, pesertaId);
      if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
      return { assessment: publicAssessment(a) };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/results\/([^/]+)\/lock$/, roles: ["superadmin"], json: true,
    handler: async (ctx, pesertaId, body) => {
      const a = await loadAssessment(ctx.env, pesertaId);
      if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
      if (a.result.status === "locked") throw new ApiError(409, "CONFLICT", "Hasil sudah dikunci");
      if (a.completedCount < a.settings.requiredAssessors) {
        throw new ApiError(409, "CONFLICT",
          `Penilaian wajib belum selesai (${a.completedCount}/${a.settings.requiredAssessors} penguji lengkap)`);
      }
      await store.ensureResultRow(ctx.env, pesertaId);
      const snapshot = {
        skills: a.avg.skills, wawancara: a.avg.wawancara, na: a.avg.na,
        category: a.avg.category, recommendation: a.avg.computedRecommendation,
        per_materi: a.avg.perMateri, per_komponen: a.avg.perKomponen,
        critical_fail: a.critical.criticalFail,
        assessors: a.assessors.filter((x) => x.complete).map((x) => x.assessor_name),
        locked_at: nowIso(),
      };
      await store.setResultStatus(ctx.env, pesertaId, "locked", {
        snapshot: JSON.stringify(snapshot), locked_by: ctx.user.id, locked_at: nowIso(),
      });
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "RESULT_LOCKED",
        entity: "results", entity_id: pesertaId,
        details: { reg_no: a.peserta.reg_no, na: a.avg.na, alasan: optString(body?.reason, "alasan") }, ip: ctx.ip,
      });
      return { ok: true };
    },
  },
  {
    method: "POST", re: /^\/api\/admin\/results\/([^/]+)\/unlock$/, roles: ["superadmin"], json: true,
    handler: async (ctx, pesertaId, body) => {
      const reason = reqString(body?.reason, "Alasan pembukaan kunci", 300, 5);
      const a = await loadAssessment(ctx.env, pesertaId);
      if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
      if (a.result.status !== "locked") throw new ApiError(409, "CONFLICT", "Hasil belum dikunci");
      await store.clearLock(ctx.env, pesertaId);
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "RESULT_UNLOCKED",
        entity: "results", entity_id: pesertaId,
        details: { reg_no: a.peserta.reg_no, alasan: reason }, ip: ctx.ip,
      });
      return { ok: true };
    },
  },
  {
    // Koreksi skor oleh superadmin — selalu tercatat di audit log dengan alasan
    method: "POST", re: /^\/api\/admin\/corrections$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const pesertaId = reqString(body.peserta_id, "peserta_id", 64);
      const modul = reqEnum(body.module, "module", ["skill", "wawancara"]);
      const targetId = reqString(body.target_id, "target_id", 64);
      const assessorId = reqString(body.assessor_id, "assessor_id", 64);
      const reason = reqString(body.reason, "Alasan koreksi", 300, 5);
      const newScore = reqInt(body.new_score, "Nilai baru", modul === "skill" ? 0 : 1, modul === "skill" ? 4 : 5);
      const a = await loadAssessment(ctx.env, pesertaId);
      if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
      const assessorRow = a.assessors.find((x) => x.assessor_id === assessorId);
      if (!assessorRow) throw new ApiError(404, "NOT_FOUND", "Penguji tidak ditemukan pada penilaian ini");
      let old = null;
      if (modul === "skill") {
        const ind = await store.getIndikator(ctx.env, targetId);
        if (!ind) throw new ApiError(404, "NOT_FOUND", "Indikator tidak ditemukan");
        old = assessorRow.skillMap[targetId] ?? null;
        await store.upsertSkillScore(ctx.env, pesertaId, assessorId, targetId, newScore);
      } else {
        const komp = await store.getKomponen(ctx.env, targetId);
        if (!komp) throw new ApiError(404, "NOT_FOUND", "Komponen tidak ditemukan");
        old = assessorRow.wawMap[targetId] ?? null;
        await store.upsertWawancaraScore(ctx.env, pesertaId, assessorId, targetId, newScore);
      }
      // Jika hasil terkunci → segarkan snapshot dengan nilai terkoreksi
      let snapshotRefreshed = false;
      if (a.result.status === "locked") {
        const fresh = await loadAssessment(ctx.env, pesertaId);
        const snapshot = {
          skills: fresh.avg.skills, wawancara: fresh.avg.wawancara, na: fresh.avg.na,
          category: fresh.avg.category, recommendation: fresh.avg.computedRecommendation,
          per_materi: fresh.avg.perMateri, per_komponen: fresh.avg.perKomponen,
          critical_fail: fresh.critical.criticalFail,
          assessors: fresh.assessors.filter((x) => x.complete).map((x) => x.assessor_name),
          locked_at: a.result.locked_at, corrected_at: nowIso(),
        };
        await store.setResultStatus(ctx.env, pesertaId, "locked", { snapshot: JSON.stringify(snapshot) });
        snapshotRefreshed = true;
      }
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "SCORE_CORRECTED",
        entity: modul === "skill" ? "skill_scores" : "wawancara_scores", entity_id: pesertaId,
        details: {
          reg_no: a.peserta.reg_no, module: modul, target_id: targetId,
          assessor_id: assessorId, assessor_name: assessorRow.assessor_name,
          nilai_lama: old, nilai_baru: newScore, alasan: reason, snapshotRefreshed,
        }, ip: ctx.ip,
      });
      return { ok: true, snapshotRefreshed };
    },
  },

  // ══ REKAPITULASI ═════════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/recap$/, roles: ["superadmin"],
    handler: async (ctx) => {
      const rows = await store.listPeserta(ctx.env, { includeInactive: false });
      const detail = [];
      const groups = {};
      for (const p of rows) {
        const a = await loadAssessment(ctx.env, p.id);
        const st = deriveStatus(a);
        detail.push(resultSummary(p, a));
        const gk = `${p.profesi || "-"}|${p.formasi || "-"}`;
        groups[gk] = groups[gk] || { profesi: p.profesi || "-", formasi: p.formasi || "-", total: 0, dinilai: 0, sum: 0, locked: 0 };
        groups[gk].total += 1;
        if (a.avg.na !== null) { groups[gk].dinilai += 1; groups[gk].sum += a.avg.na; }
        if (st === "locked") groups[gk].locked += 1;
      }
      const summary = Object.values(groups).map((g) => ({
        ...g, rata_na: g.dinilai ? g.sum / g.dinilai : null,
      })).sort((x, y) => (x.profesi + x.formasi).localeCompare(y.profesi + y.formasi));
      return { summary, detail };
    },
  },

  // ══ AUDIT LOG ════════════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/audit$/, roles: ["superadmin"],
    handler: async (ctx) => {
      const action = ctx.url.searchParams.get("action") || undefined;
      const actorId = ctx.url.searchParams.get("actor") || undefined;
      const limit = ctx.url.searchParams.get("limit") || undefined;
      return { audit: await store.listAudit(ctx.env, { action, actorId, limit }) };
    },
  },

  // ══ PENANDATANGAN ════════════════════════════════════════════════════════
  {
    method: "GET", re: /^\/api\/admin\/signatories$/, roles: ["superadmin"],
    handler: async (ctx) => ({ signatories: await store.listSignatories(ctx.env, true) }),
  },
  {
    method: "POST", re: /^\/api\/admin\/signatories$/, roles: ["superadmin"], json: true,
    handler: async (ctx, body) => {
      const name = reqString(body.name, "Nama", 120);
      const jabatan = reqString(body.jabatan, "Jabatan", 120);
      const nip = optString(body.nip, "NIP", 40);
      const roleLabel = optString(body.role_label, "Label peran", 60) || "Mengetahui";
      const position = reqInt(body.position ?? 0, "Posisi", 0, 99);
      const img = optSignatureDataUrl(body.signature_image, "Gambar tanda tangan");
      const id = uuid();
      await store.insertSignatory(ctx.env, {
        id, name, nip, jabatan, role_label: roleLabel, signature_image: img, position,
      });
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "SIGNATORY_SAVED",
        entity: "signatories", entity_id: id, details: { name, jabatan }, ip: ctx.ip,
      });
      return { ok: true, id };
    },
  },
  {
    method: "PUT", re: /^\/api\/admin\/signatories\/([^/]+)$/, roles: ["superadmin"], json: true,
    handler: async (ctx, id, body) => {
      const fields = {};
      if (body.name !== undefined) fields.name = reqString(body.name, "Nama", 120);
      if (body.nip !== undefined) fields.nip = optString(body.nip, "NIP", 40);
      if (body.jabatan !== undefined) fields.jabatan = reqString(body.jabatan, "Jabatan", 120);
      if (body.role_label !== undefined) fields.role_label = optString(body.role_label, "Label peran", 60) || "Mengetahui";
      if (body.position !== undefined) fields.position = reqInt(body.position, "Posisi", 0, 99);
      if (body.is_active !== undefined) fields.is_active = reqBool(body.is_active, "is_active");
      if (body.signature_image !== undefined) {
        fields.signature_image = optSignatureDataUrl(body.signature_image, "Gambar tanda tangan");
      }
      if (!Object.keys(fields).length) throw new ApiError(400, "VALIDATION", "Tidak ada perubahan");
      await store.updateSignatory(ctx.env, id, fields);
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "SIGNATORY_SAVED",
        entity: "signatories", entity_id: id, details: { keys: Object.keys(fields) }, ip: ctx.ip,
      });
      return { ok: true };
    },
  },
];

// ── Helper ──────────────────────────────────────────────────────────────────
function resultSummary(p, a) {
  return {
    id: p.id, reg_no: p.reg_no, full_name: p.full_name,
    profesi: p.profesi, formasi: p.formasi, unit_penempatan: p.unit_penempatan,
    peserta_active: p.is_active,
    status: deriveStatus(a),
    na: a.avg.na, category: a.avg.category,
    skills: a.avg.skills, wawancara: a.avg.wawancara,
    recommendation: a.avg.computedRecommendation,
    criticalFail: a.critical.criticalFail,
    completedCount: a.completedCount,
    requiredAssessors: a.settings.requiredAssessors,
    assessors: a.assessors.filter((x) => x.complete).map((x) => x.assessor_name),
  };
}

function publicAssessment(a) {
  return {
    peserta: a.peserta,
    status: deriveStatus(a),
    requiredAssessors: a.settings.requiredAssessors,
    completedCount: a.completedCount,
    avg: a.avg,
    critical: a.critical,
    instrument: {
      skillMateri: a.instrument.skill.materi,
      skillIndikator: a.instrument.skill.indikator,
      wawancaraKomponen: a.instrument.wawancara,
    },
    assessors: a.assessors.map((x) => ({
      assessor_id: x.assessor_id, assessor_name: x.assessor_name, assessor_nip: x.assessor_nip,
      has_skill: x.has_skill, has_wawancara: x.has_wawancara,
      skills: x.skills, wawancara: x.wawancara, na: x.na, complete: x.complete,
      skillMap: x.skillMap, wawMap: x.wawMap,
      meta: x.meta ? {
        catatan: x.meta.catatan, rekomendasi: x.meta.rekomendasi,
        critical_fail: x.meta.critical_fail, critical_note: x.meta.critical_note,
      } : null,
      last_activity: x.last_activity,
    })),
    result: {
      status: a.result.status, locked_at: a.result.locked_at,
      locked_by: a.result.locked_by, snapshot: a.result.snapshot ? JSON.parse(a.result.snapshot) : null,
    },
  };
}

async function auditInstrumen(ctx, action, entity, entityId, details) {
  await store.writeAudit(ctx.env, {
    actor_id: ctx.user.id, actor_name: ctx.user.full_name,
    action, entity, entity_id: entityId, details, ip: ctx.ip,
  });
}
