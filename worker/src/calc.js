/**
 * TEST - Mesin perhitungan skor (murni, tanpa I/O).
 * Kopi identik dari logika ini ada di frontend/js/calc.js untuk tampilan live;
 * Sisi server (file ini) adalah sumber kebenaran final.
 *
 * Aturan:
 * - Nilai materi skills = rata-rata (skor indikator / 4) x 100 (butuh semua indikator terisi)
 * - Nilai Skills Test   = SUM(nilai_materi x bobot_materi) / SUM(bobot)
 * - Nilai wawancara     = (SUM skor / (n x 5)) x 100
 * - NA                  = skills x bobot_skills% + wawancara x bobot_wawancara%
 * - Pembulatan HANYA saat tampil (2 desimal). Simpan/olah nilai penuh.
 */

export const SKILL_MAX = 4;
export const WAWANCARA_MAX = 5;

export function fmt2(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "-";
  return Number(n).toFixed(2).replace(".", ",");
}

/** Nilai satu materi (0..100) dari skor indikator; null jika belum lengkap. */
export function materiValue(indikatorList, scoresById) {
  if (!indikatorList.length) return null;
  let sum = 0;
  for (const ind of indikatorList) {
    const v = scoresById[ind.id];
    if (v === null || v === undefined) return null;
    sum += v;
  }
  return (sum / (indikatorList.length * SKILL_MAX)) * 100;
}

/** Rata-rata skor mentah satu materi (untuk tampilan "3,40 dari 4"). */
export function materiRawAvg(indikatorList, scoresById) {
  let sum = 0;
  for (const ind of indikatorList) {
    const v = scoresById[ind.id];
    if (v === null || v === undefined) return null;
    sum += v;
  }
  return sum / indikatorList.length;
}

/**
 * Rekap skills: { perMateri: [{id,name,bobot,raw,value|null}], total|null, complete }
 * indikatorByMateri: Map materi_id -> [{id,...}]
 */
export function skillsTotals(materiList, indikatorByMateri, scoresById) {
  const perMateri = [];
  let total = 0, bobotSum = 0, complete = true;
  for (const m of materiList) {
    const inds = indikatorByMateri.get(m.id) || [];
    const value = materiValue(inds, scoresById);
    const raw = materiRawAvg(inds, scoresById);
    if (value === null) complete = false;
    else { total += value * m.bobot; bobotSum += m.bobot; }
    perMateri.push({ id: m.id, name: m.name, bobot: m.bobot, raw, value });
  }
  return {
    perMateri,
    total: bobotSum > 0 ? total / bobotSum : null,
    complete: complete && bobotSum > 0,
  };
}

/** Rekap wawancara: { perKomponen, total|null, complete } */
export function wawancaraTotals(komponenList, scoresById) {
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
    total: complete && komponenList.length
      ? (sum / (komponenList.length * WAWANCARA_MAX)) * 100
      : null,
    complete: complete && komponenList.length > 0,
  };
}

/** NA dari dua komponen (angka 0..100 atau null). */
export function finalNA(skillsTotal, wawancaraTotal, weights) {
  const { skills, wawancara } = weights; // persen, mis. 70/30
  const s = Number(skillsTotal), w = Number(wawancaraTotal);
  if (s === null || s === undefined || Number.isNaN(s)) return null;
  if (w === null || w === undefined || Number.isNaN(w)) return null;
  return (s * skills + w * wawancara) / 100;
}

/** Kategori berdasarkan ambang pada settings.kategori. */
export function categoryOf(na, categories) {
  if (na === null || na === undefined || Number.isNaN(na)) return null;
  const sorted = [...categories].sort((a, b) => b.min - a.min);
  for (const c of sorted) if (na >= c.min) return c.label;
  return sorted.length ? sorted[sorted.length - 1].label : null;
}

/** Rekomendasi otomatis sistem (deterministik) berdasarkan aturan superadmin. */
export function systemRecommendation(na, criticalFail, rules) {
  if (na === null || na === undefined || Number.isNaN(na)) return null;
  const r = rules || {};
  if (criticalFail && r.critical_fail_policy === "force_not_recommended") {
    return "Tidak direkomendasikan";
  }
  if (na >= (r.sangat_baik_min ?? 85)) return "Direkomendasikan";
  if (na >= (r.pertimbangan_min ?? 65)) return "Direkomendasikan dengan pertimbangan";
  return "Tidak direkomendasikan";
}

/** Apakah penilaian satu penguji lengkap? */
export function assessorComplete(skills, wawancara, meta) {
  return Boolean(
    skills?.complete && wawancara?.complete &&
    meta && meta.rekomendasi
  );
}

/** Rata-rata nilai antar-penguji yang SUDAH lengkap. null jika tidak ada. */
export function combineAssessors(perAssessorValues) {
  const vals = perAssessorValues.filter((v) => v !== null && v !== undefined && !Number.isNaN(v));
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

/** Gabungkan penanda critical fail: cukup satu penguji menandai. */
export function combineCritical(metas) {
  const flagged = (metas || []).filter((m) => m && m.critical_fail);
  return {
    criticalFail: flagged.length > 0,
    notes: flagged.map((m) => ({ assessor: m.assessor_name, note: m.critical_note || "" })),
  };
}
