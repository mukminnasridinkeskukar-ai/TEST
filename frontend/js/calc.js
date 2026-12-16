/**
 * TEST - Kalkulasi skor sisi FRONTEND untuk tampilan live.
 * Harus sinkron dengan worker/src/calc.js (server = sumber kebenaran final).
 */

export const SKILL_MAX = 4;
export const WAWANCARA_MAX = 5;

export function fmt2(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "-";
  return Number(n).toFixed(2).replace(".", ",");
}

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

export function materiRawAvg(indikatorList, scoresById) {
  let sum = 0;
  for (const ind of indikatorList) {
    const v = scoresById[ind.id];
    if (v === null || v === undefined) return null;
    sum += v;
  }
  return sum / indikatorList.length;
}

export function skillsTotals(materiList, indikatorByMateri, scoresById) {
  const perMateri = [];
  let total = 0, bobotSum = 0, complete = true;
  for (const m of materiList) {
    const inds = indikatorByMateri.get(m.id) || [];
    const value = materiValue(inds, scoresById);
    if (value === null) complete = false;
    else { total += value * m.bobot; bobotSum += m.bobot; }
    perMateri.push({ id: m.id, name: m.name, bobot: m.bobot, raw: materiRawAvg(inds, scoresById), value });
  }
  return {
    perMateri,
    total: bobotSum > 0 ? total / bobotSum : null,
    complete: complete && bobotSum > 0,
  };
}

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

export function finalNA(skillsTotal, wawancaraTotal, weights) {
  const s = Number(skillsTotal), w = Number(wawancaraTotal);
  if (s === null || s === undefined || Number.isNaN(s)) return null;
  if (w === null || w === undefined || Number.isNaN(w)) return null;
  return (s * weights.skills + w * weights.wawancara) / 100;
}

export function categoryOf(na, categories) {
  if (na === null || na === undefined || Number.isNaN(na)) return null;
  const sorted = [...categories].sort((a, b) => b.min - a.min);
  for (const c of sorted) if (na >= c.min) return c.label;
  return sorted.length ? sorted[sorted.length - 1].label : null;
}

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
