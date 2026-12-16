/**
 * TEST - Service layer: memuat dan menggabungkan penilaian multi-penguji.
 * Semua route, dashboard, dan PDF memakai fungsi di sini agar konsisten.
 */
import * as store from "./store.js";
import {
  skillsTotals, wawancaraTotals, finalNA, categoryOf,
  systemRecommendation, assessorComplete, combineAssessors, combineCritical,
} from "./calc.js";

export async function getActiveSettings(env) {
  const s = await store.getSettings(env);
  return {
    raw: s,
    weights: {
      skills: Number(s.bobot_skills ?? 70),
      wawancara: Number(s.bobot_wawancara ?? 30),
    },
    categories: Array.isArray(s.kategori) && s.kategori.length
      ? s.kategori : [{ min: 85, label: "Sangat Baik" }, { min: 75, label: "Baik" },
        { min: 65, label: "Cukup" }, { min: 0, label: "Kurang" }],
    rules: s.rekomendasi_rules || {},
    requiredAssessors: Math.max(1, Number(s.required_assessors ?? 1) || 1),
  };
}

/**
 * Muat penilaian lengkap satu peserta.
 * opts.assessorId: jika diset, sertakan `mine` (skor penguji tsb) untuk formulir.
 */
export async function loadAssessment(env, pesertaId, opts = {}) {
  const peserta = await store.getPeserta(env, pesertaId);
  if (!peserta) return null;

  const settings = await getActiveSettings(env);
  const skillInstr = await store.getSkillInstrument(env);
  const wawInstr = await store.getWawancaraInstrument(env);

  const indikatorByMateri = new Map();
  for (const ind of skillInstr.indikator) {
    if (!indikatorByMateri.has(ind.materi_id)) indikatorByMateri.set(ind.materi_id, []);
    indikatorByMateri.get(ind.materi_id).push(ind);
  }

  const skillScoresAll = await store.getSkillScores(env, pesertaId);
  const wawScoresAll = await store.getWawancaraScores(env, pesertaId);
  const metas = await store.listMetas(env, pesertaId);

  // kumpulkan semua penguji yang pernah memberi skor/meta
  const assessorIds = new Set();
  for (const r of [...skillScoresAll, ...wawScoresAll]) assessorIds.add(r.assessor_id);
  for (const m of metas) assessorIds.add(m.assessor_id);

  const assessors = [];
  for (const aid of assessorIds) {
    const u = await store.getUserById(env, aid);
    if (!u) continue;
    const skillMap = {};
    for (const r of skillScoresAll.filter((r) => r.assessor_id === aid)) skillMap[r.indikator_id] = r.score;
    const wawMap = {};
    for (const r of wawScoresAll.filter((r) => r.assessor_id === aid)) wawMap[r.komponen_id] = r.score;
    const meta = metas.find((m) => m.assessor_id === aid) || null;
    const skills = skillsTotals(skillInstr.materi, indikatorByMateri, skillMap);
    const wawancara = wawancaraTotals(wawInstr, wawMap);
    const na = finalNA(skills.total, wawancara.total, settings.weights);
    assessors.push({
      assessor_id: aid,
      assessor_name: u.full_name,
      assessor_nip: u.nip,
      has_skill: Object.keys(skillMap).length > 0,
      has_wawancara: Object.keys(wawMap).length > 0,
      skillMap, wawMap, meta,
      skills, wawancara, na,
      complete: assessorComplete(skills, wawancara, meta),
      last_activity: latestTs(skillScoresAll.filter((r) => r.assessor_id === aid)
        .concat(wawScoresAll.filter((r) => r.assessor_id === aid))),
    });
  }
  assessors.sort((a, b) => a.assessor_name.localeCompare(b.assessor_name));

  const completed = assessors.filter((a) => a.complete);
  const avgSkills = combineAssessors(completed.map((a) => a.skills.total));
  const avgWawancara = combineAssessors(completed.map((a) => a.wawancara.total));
  const na = finalNA(avgSkills, avgWawancara, settings.weights);
  const category = categoryOf(na, settings.categories);
  const critical = combineCritical(metas);
  const computedRecommendation = systemRecommendation(na, critical.criticalFail, settings.rules);

  // rata-rata per baris tabel (untuk PDF): rata-rata nilai materi antar penguji lengkap
  const perMateriAvg = skillInstr.materi.map((m) => ({
    id: m.id, name: m.name, bobot: m.bobot,
    raw: combineAssessors(completed.map((a) => a.skills.perMateri.find((x) => x.id === m.id)?.raw ?? null)),
    value: combineAssessors(completed.map((a) => a.skills.perMateri.find((x) => x.id === m.id)?.value ?? null)),
  }));
  const perKomponenAvg = wawInstr.map((k) => ({
    id: k.id, text: k.text,
    score: combineAssessors(completed.map((a) => a.wawancara.perKomponen.find((x) => x.id === k.id)?.score ?? null)),
  }));

  const result = await store.getResult(env, pesertaId);

  const out = {
    peserta,
    settings: {
      weights: settings.weights, categories: settings.categories,
      requiredAssessors: settings.requiredAssessors,
      kegiatan_nama: settings.raw.kegiatan_nama || "",
    },
    instrument: { skill: skillInstr, wawancara: wawInstr },
    assessors,
    completedCount: completed.length,
    avg: {
      skills: avgSkills, wawancara: avgWawancara, na,
      perMateri: perMateriAvg, perKomponen: perKomponenAvg,
      category, computedRecommendation,
    },
    critical,
    metas,
    result: result || { peserta_id: pesertaId, status: "pending", snapshot: null, locked_by: null, locked_at: null },
  };

  if (opts.assessorId) {
    const mine = assessors.find((a) => a.assessor_id === opts.assessorId) || null;
    out.mine = mine
      ? { skillMap: mine.skillMap, wawMap: mine.wawMap, meta: mine.meta, skills: mine.skills, wawancara: mine.wawancara, na: mine.na, complete: mine.complete }
      : { skillMap: {}, wawMap: {}, meta: null, skills: skillsTotals(skillInstr.materi, indikatorByMateri, {}), wawancara: wawancaraTotals(wawInstr, {}), na: null, complete: false };
  }
  return out;
}

function latestTs(rows) {
  let max = null;
  for (const r of rows) {
    const t = new Date(r.updated_at).getTime();
    if (!max || t > max) max = t;
  }
  return max ? new Date(max).toISOString() : null;
}

/** Status agregat hasil: pending / final / locked (dipakai saat simpan & tampil). */
export function deriveStatus(assessment) {
  if (assessment.result.status === "locked") return "locked";
  return assessment.completedCount >= assessment.settings.requiredAssessors ? "final" : "pending";
}

/** Ringkasan untuk dashboard. */
export async function dashboardStats(env, user) {
  const settings = await getActiveSettings(env);
  const pesertaList = await store.listPeserta(env);
  const results = await store.listResults(env);
  const perPeserta = [];
  for (const p of pesertaList) {
    const a = await loadAssessment(env, p.id);
    const st = deriveStatus(a);
    perPeserta.push({
      id: p.id, reg_no: p.reg_no, full_name: p.full_name, profesi: p.profesi,
      formasi: p.formasi, unit_penempatan: p.unit_penempatan,
      status: st, na: a.avg.na, category: a.avg.category,
      completedCount: a.completedCount, requiredAssessors: a.settings.requiredAssessors,
      criticalFail: a.critical.criticalFail,
      recommendation: a.avg.computedRecommendation,
    });
  }
  const evaluated = perPeserta.filter((p) => p.na !== null);
  const avgNa = evaluated.length
    ? evaluated.reduce((s, p) => s + p.na, 0) / evaluated.length : null;
  const byProfesi = {};
  for (const p of perPeserta) {
    const k = p.profesi || "(tidak diisi)";
    byProfesi[k] = byProfesi[k] || { profesi: k, total: 0, dinilai: 0, rata: null, sum: 0 };
    byProfesi[k].total += 1;
    if (p.na !== null) { byProfesi[k].dinilai += 1; byProfesi[k].sum += p.na; }
  }
  for (const k of Object.keys(byProfesi)) {
    byProfesi[k].rata = byProfesi[k].dinilai ? byProfesi[k].sum / byProfesi[k].dinilai : null;
    delete byProfesi[k].sum;
  }
  const recent = user.role === "superadmin"
    ? await store.recentAudit(env, 10)
    : [];
  return {
    totals: {
      peserta: perPeserta.length,
      sudahDinilai: evaluated.length,
      belumDinilai: perPeserta.length - evaluated.length,
      selesai: perPeserta.filter((p) => p.status === "locked").length,
      rataNa: avgNa,
    },
    byProfesi: Object.values(byProfesi).sort((a, b) => b.total - a.total),
    peserta: perPeserta,
    recent,
  };
}
