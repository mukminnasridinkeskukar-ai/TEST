/**
 * TEST - Route TIM REKRUTMEN (assessor): daftar peserta, input skor skills &
 * wawancara (autosave), catatan/rekomendasi/critical fail, hasil penilaian.
 * Penguji hanya dapat mengubah skor miliknya sendiri; skor penguji lain tidak
 * pernah tersentuh. Hasil terkunci ditolak (423).
 */
import * as store from "../store.js";
import { loadAssessment, getActiveSettings, deriveStatus } from "../service.js";
import { json } from "../respond.js";
import {
  ApiError, reqString, optString, reqEnum, readJson, parseScoreMap,
} from "../validate.js";
import { fmt2 } from "../calc.js";

const REKOMENDASI = [
  "Direkomendasikan",
  "Direkomendasikan dengan pertimbangan",
  "Tidak direkomendasikan",
];

async function assertEditable(ctx, pesertaId) {
  const a = await loadAssessment(ctx.env, pesertaId, { assessorId: ctx.user.id });
  if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
  if (!a.peserta.is_active) throw new ApiError(409, "CONFLICT", "Peserta sudah dinonaktifkan");
  if (a.result.status === "locked") {
    throw new ApiError(423, "LOCKED", "Hasil penilaian sudah dikunci dan tidak dapat diubah oleh tim rekrutmen");
  }
  return a;
}

export const assessorRoutes = [

  // ── Konfigurasi untuk perhitungan live di formulir (tanpa data sensitif) ──
  {
    method: "GET", re: /^\/api\/assessor\/config$/, roles: ["assessor"],
    handler: async (ctx) => {
      const s = await getActiveSettings(ctx.env);
      return {
        weights: s.weights, categories: s.categories, rules: s.rules,
        requiredAssessors: s.requiredAssessors,
      };
    },
  },

  // ── Daftar peserta + progres penguji ini ──
  {
    method: "GET", re: /^\/api\/assessor\/participants$/, roles: ["assessor"],
    handler: async (ctx) => {
      const q = ctx.url.searchParams.get("q") || undefined;
      const profesi = ctx.url.searchParams.get("profesi") || undefined;
      const formasi = ctx.url.searchParams.get("formasi") || undefined;
      const rows = await store.listPeserta(ctx.env, { q, profesi, formasi });
      const settings = await getActiveSettings(ctx.env);
      const out = [];
      for (const p of rows) {
        const a = await loadAssessment(ctx.env, p.id, { assessorId: ctx.user.id });
        out.push({
          id: p.id, reg_no: p.reg_no, full_name: p.full_name, profesi: p.profesi,
          formasi: p.formasi, unit_penempatan: p.unit_penempatan,
          status: deriveStatus(a),
          requiredAssessors: a.settings.requiredAssessors,
          completedCount: a.completedCount,
          my: {
            skillFilled: Object.keys(a.mine.skillMap).length,
            skillTotal: a.instrument.skill.indikator.length,
            wawancaraFilled: Object.keys(a.mine.wawMap).length,
            wawancaraTotal: a.instrument.wawancara.length,
            hasMeta: Boolean(a.mine.meta?.rekomendasi),
            complete: a.mine.complete,
            myNa: a.mine.na,
          },
          aggregateVisible: a.completedCount >= a.settings.requiredAssessors,
          aggregateNa: a.completedCount >= a.settings.requiredAssessors ? a.avg.na : null,
          aggregateCategory: a.completedCount >= a.settings.requiredAssessors ? a.avg.category : null,
          criticalFail: a.critical.criticalFail,
        });
      }
      void settings;
      return { peserta: out };
    },
  },

  // ── Skills Test ──
  {
    method: "GET", re: /^\/api\/assessor\/skill\/([^/]+)$/, roles: ["assessor"],
    handler: async (ctx, pesertaId) => {
      const a = await loadAssessment(ctx.env, pesertaId, { assessorId: ctx.user.id });
      if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
      return {
        peserta: a.peserta,
        locked: a.result.status === "locked",
        instrument: a.instrument.skill,
        mine: { skillMap: a.mine.skillMap, nilai: a.mine.skills, na: a.mine.na },
        aggregate: { skills: a.avg.skills, na: a.avg.na },
        weights: a.settings.weights,
        status: deriveStatus(a),
      };
    },
  },
  {
    method: "PUT", re: /^\/api\/assessor\/skill\/([^/]+)$/, roles: ["assessor"], json: true,
    handler: async (ctx, pesertaId, body) => {
      const a = await assertEditable(ctx, pesertaId);
      const scores = parseScoreMap(body.scores, 0, 4, "Skor skills");
      const validIds = new Set(a.instrument.skill.indikator.map((i) => i.id));
      let changed = 0;
      for (const [id, score] of Object.entries(scores)) {
        if (!validIds.has(id)) throw new ApiError(400, "VALIDATION", `Indikator tidak dikenal: ${id}`);
        await store.upsertSkillScore(ctx.env, pesertaId, ctx.user.id, id, score);
        changed++;
      }
      await store.ensureResultRow(ctx.env, pesertaId);
      const fresh = await loadAssessment(ctx.env, pesertaId, { assessorId: ctx.user.id });
      if (changed) {
        await store.writeAudit(ctx.env, {
          actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "SCORE_SAVED",
          entity: "skill_scores", entity_id: pesertaId,
          details: { reg_no: a.peserta.reg_no, jumlah_skor: changed,
                     nilai_skills_sendiri: fresh.mine.skills.total }, ip: ctx.ip,
        });
      }
      return {
        ok: true, saved: changed,
        mine: { nilai: fresh.mine.skills, na: fresh.mine.na, complete: fresh.mine.complete },
        status: deriveStatus(fresh),
      };
    },
  },

  // ── Wawancara ──
  {
    method: "GET", re: /^\/api\/assessor\/wawancara\/([^/]+)$/, roles: ["assessor"],
    handler: async (ctx, pesertaId) => {
      const a = await loadAssessment(ctx.env, pesertaId, { assessorId: ctx.user.id });
      if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
      return {
        peserta: a.peserta,
        locked: a.result.status === "locked",
        instrument: a.instrument.wawancara,
        mine: { wawMap: a.mine.wawMap, nilai: a.mine.wawancara, na: a.mine.na },
        aggregate: { wawancara: a.avg.wawancara, na: a.avg.na },
        weights: a.settings.weights,
        status: deriveStatus(a),
      };
    },
  },
  {
    method: "PUT", re: /^\/api\/assessor\/wawancara\/([^/]+)$/, roles: ["assessor"], json: true,
    handler: async (ctx, pesertaId, body) => {
      const a = await assertEditable(ctx, pesertaId);
      const scores = parseScoreMap(body.scores, 1, 5, "Skor wawancara");
      const validIds = new Set(a.instrument.wawancara.map((k) => k.id));
      let changed = 0;
      for (const [id, score] of Object.entries(scores)) {
        if (!validIds.has(id)) throw new ApiError(400, "VALIDATION", `Komponen tidak dikenal: ${id}`);
        await store.upsertWawancaraScore(ctx.env, pesertaId, ctx.user.id, id, score);
        changed++;
      }
      await store.ensureResultRow(ctx.env, pesertaId);
      const fresh = await loadAssessment(ctx.env, pesertaId, { assessorId: ctx.user.id });
      if (changed) {
        await store.writeAudit(ctx.env, {
          actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "SCORE_SAVED",
          entity: "wawancara_scores", entity_id: pesertaId,
          details: { reg_no: a.peserta.reg_no, jumlah_skor: changed,
                     nilai_wawancara_sendiri: fresh.mine.wawancara.total }, ip: ctx.ip,
        });
      }
      return {
        ok: true, saved: changed,
        mine: { nilai: fresh.mine.wawancara, na: fresh.mine.na, complete: fresh.mine.complete },
        status: deriveStatus(fresh),
      };
    },
  },

  // ── Meta: catatan, rekomendasi, critical fail ──
  {
    method: "GET", re: /^\/api\/assessor\/meta\/([^/]+)$/, roles: ["assessor"],
    handler: async (ctx, pesertaId) => {
      const a = await loadAssessment(ctx.env, pesertaId, { assessorId: ctx.user.id });
      if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");
      return {
        peserta: a.peserta,
        locked: a.result.status === "locked",
        meta: a.mine.meta ? {
          catatan: a.mine.meta.catatan, rekomendasi: a.mine.meta.rekomendasi,
          critical_fail: a.mine.meta.critical_fail, critical_note: a.mine.meta.critical_note,
        } : { catatan: null, rekomendasi: null, critical_fail: false, critical_note: null },
        criticalIndikator: a.instrument.skill.indikator.filter((i) => i.is_critical).map((i) => ({
          id: i.id, text: i.text, scored_zero: a.mine.skillMap[i.id] === 0,
        })),
        complete: a.mine.complete,
      };
    },
  },
  {
    method: "PUT", re: /^\/api\/assessor\/meta\/([^/]+)$/, roles: ["assessor"], json: true,
    handler: async (ctx, pesertaId, body) => {
      const a = await assertEditable(ctx, pesertaId);
      const catatan = optString(body.catatan, "Catatan", 2000);
      const rekomendasi = body.rekomendasi === null || body.rekomendasi === undefined
        ? null : reqEnum(body.rekomendasi, "Rekomendasi", REKOMENDASI);
      const criticalFail = body.critical_fail === true;
      const criticalNote = optString(body.critical_note, "Catatan critical fail", 1000);
      if (criticalFail && !criticalNote) {
        throw new ApiError(400, "VALIDATION", "Critical fail wajib disertai keterangan");
      }
      // Lewati penyimpanan bila seluruh isi meta kosong (hindari baris kosong berulang)
      const metaEmpty = !catatan && !rekomendasi && !criticalFail && !criticalNote;
      const existingMeta = a.mine.meta;
      if (metaEmpty && !existingMeta) {
        return { ok: true, skipped: true, complete: a.mine.complete, status: deriveStatus(a) };
      }
      await store.upsertMeta(ctx.env, pesertaId, ctx.user.id, {
        catatan, rekomendasi, critical_fail: criticalFail, critical_note: criticalNote,
      });
      await store.ensureResultRow(ctx.env, pesertaId);
      const fresh = await loadAssessment(ctx.env, pesertaId, { assessorId: ctx.user.id });
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "META_SAVED",
        entity: "assessment_meta", entity_id: pesertaId,
        details: { reg_no: a.peserta.reg_no, rekomendasi, critical_fail: criticalFail }, ip: ctx.ip,
      });
      return { ok: true, complete: fresh.mine.complete, status: deriveStatus(fresh) };
    },
  },

  // ── Hasil penilaian yang terlihat oleh penguji ──
  {
    method: "GET", re: /^\/api\/assessor\/results$/, roles: ["assessor"],
    handler: async (ctx) => {
      const rows = await store.listPeserta(ctx.env);
      const out = [];
      for (const p of rows) {
        const a = await loadAssessment(ctx.env, p.id, { assessorId: ctx.user.id });
        if (!a.assessors.some((x) => x.assessor_id === ctx.user.id)) continue; // hanya peserta yang dia nilai
        out.push({
          id: p.id, reg_no: p.reg_no, full_name: p.full_name, profesi: p.profesi,
          formasi: p.formasi,
          status: deriveStatus(a),
          my: { skills: a.mine.skills.total, wawancara: a.mine.wawancara.total,
                na: a.mine.na, complete: a.mine.complete,
                rekomendasi: a.mine.meta?.rekomendasi ?? null,
                critical_fail: a.mine.meta?.critical_fail ?? false,
                tanggal: a.assessors.find((x) => x.assessor_id === ctx.user.id)?.last_activity ?? null },
          aggregate: a.completedCount >= a.settings.requiredAssessors
            ? { skills: a.avg.skills, wawancara: a.avg.wawancara, na: a.avg.na,
                category: a.avg.category, recommendation: a.avg.computedRecommendation }
            : null,
        });
      }
      return { results: out };
    },
  },
];
