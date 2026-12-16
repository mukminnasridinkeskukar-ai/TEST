/**
 * TEST - View penilaian (tim rekrutmen): daftar peserta + formulir Skills Test
 * dan Wawancara. Perubahan skor langsung menghitung ulang nilai (live, tanpa
 * tombol hitung) dan tersimpan otomatis ke database Neon via backend.
 * Koneksi terputus: perubahan ditahan di memori halaman dan dicoba ulang
 * otomatis — tidak memakai localStorage sesuai kebijakan sistem.
 */
import { api, ApiError, isOfflineError } from "../api.js";
import { esc, toast, spinner, errorBox, emptyState, fmtDateTime, debounce, nowClock } from "../ui.js";
import { skillsTotals, wawancaraTotals, finalNA, categoryOf, systemRecommendation, fmt2 } from "../calc.js";

const SCALE_SKILL = "Skala skor: 4 = Sangat Baik, 3 = Baik, 2 = Cukup, 1 = Kurang, 0 = Tidak mampu melakukan / tidak memahami";
const SCALE_WAW = "Skala skor: 1 = Sangat Kurang hingga 5 = Sangat Baik";

export async function renderAssessList(container, module) {
  container.innerHTML = spinner("Memuat daftar penilaian…");
  let data;
  try {
    data = await api.get("/api/assessor/participants");
  } catch (err) {
    container.innerHTML = errorBox(err.message);
    return;
  }
  const label = module === "skill" ? "Input Skills Test" : "Input Wawancara";
  container.innerHTML = `
    <div class="page-head">
      <h2>${label}</h2>
      <p class="muted">Pilih peserta untuk membuka formulir penilaian. Skor tersimpan otomatis dan tidak mengubah skor penguji lain.</p>
    </div>
    <div class="card"><div class="table-wrap" id="assess-table"></div></div>`;

  const rows = data.peserta || [];
  const el = container.querySelector("#assess-table");
  if (!rows.length) { el.innerHTML = emptyState("Belum ada peserta yang didaftarkan oleh superadmin."); return; }
  el.innerHTML = `
    <table class="table">
      <thead><tr><th>Peserta</th><th>No. Registrasi</th><th>Progres Anda</th><th></th></tr></thead>
      <tbody>
        ${rows.map((p) => {
          const my = p.my || {};
          const filled = module === "skill" ? my.skillFilled : my.wawancaraFilled;
          const total = module === "skill" ? my.skillTotal : my.wawancaraTotal;
          return `<tr>
            <td><strong>${esc(p.full_name)}</strong>${p.criticalFail ? ' <span class="chip chip-red">Critical fail</span>' : ""}</td>
            <td>${esc(p.reg_no)}</td>
            <td><span class="chip ${filled === total ? "chip-teal" : "chip-gray"}">${filled}/${total} terisi</span>
              ${my.hasMeta ? '<span class="chip chip-blue">Rekomendasi ✓</span>' : ""}</td>
            <td><a class="btn btn-sm btn-primary" href="#/assess/${module}/${esc(p.id)}">Buka formulir</a></td>
          </tr>`;
        }).join("")}
      </tbody>
    </table>`;
}

// ── Formulir penilaian (tab Skills / tab Wawancara & Rekomendasi) ───────────
export async function renderSkillForm(container, pesertaId) {
  return renderAssessmentPage(container, pesertaId, "skill");
}
export async function renderWawancaraForm(container, pesertaId) {
  return renderAssessmentPage(container, pesertaId, "wawancara");
}

async function renderAssessmentPage(container, pesertaId, initialTab) {
  container.innerHTML = spinner("Memuat formulir penilaian…");
  let skill, waw, meta, cfg;
  try {
    [skill, waw, meta, cfg] = await Promise.all([
      api.get(`/api/assessor/skill/${pesertaId}`),
      api.get(`/api/assessor/wawancara/${pesertaId}`),
      api.get(`/api/assessor/meta/${pesertaId}`),
      api.get("/api/assessor/config"),
    ]);
  } catch (err) {
    container.innerHTML = errorBox(err.message);
    return;
  }

  const peserta = skill.peserta;
  const locked = skill.locked;
  const scores = { skill: { ...skill.mine.skillMap }, wawancara: { ...waw.mine.wawMap } };
  const metaState = {
    catatan: meta.meta?.catatan || "",
    rekomendasi: meta.meta?.rekomendasi || "",
    critical_fail: Boolean(meta.meta?.critical_fail),
    critical_note: meta.meta?.critical_note || "",
  };
  let dirty = false;
  let saving = false;

  const indByMateri = new Map();
  for (const ind of skill.instrument.indikator) {
    if (!indByMateri.has(ind.materi_id)) indByMateri.set(ind.materi_id, []);
    indByMateri.get(ind.materi_id).push(ind);
  }

  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div>
        <a href="#/assess/${initialTab}" class="backlink">&larr; Daftar penilaian</a>
        <h2>${esc(peserta.full_name)}</h2>
        <p class="muted">${esc(peserta.reg_no)} • ${esc(peserta.profesi)}${peserta.formasi ? " • " + esc(peserta.formasi) : ""}</p>
      </div>
      <div id="head-status"></div>
    </div>

    ${locked ? `<div class="notice notice-red">Hasil penilaian peserta ini sudah <strong>DIKUNCI</strong> oleh superadmin. Skor tidak dapat diubah lagi.</div>` : ""}

    <div class="tabs" role="tablist">
      <button class="tab-btn" id="tab-skill" role="tab">1 · Skills Test</button>
      <button class="tab-btn" id="tab-wawancara" role="tab">2 · Wawancara &amp; Rekomendasi</button>
    </div>

    <div class="assess-layout">
      <section id="panel-skill" class="assess-panel" role="tabpanel">
        <div class="card">
          <div class="card-body">
            <p class="scale-note">${SCALE_SKILL}</p>
            <p class="muted small">Butir bertanda <span class="chip chip-red">K</span> adalah indikator kritis keselamatan pasien. Skor 0 pada butir ini sebaiknya ditandai sebagai <em>critical fail</em> pada tab Wawancara &amp; Rekomendasi.</p>
          </div>
        </div>
        <div id="materi-list"></div>
      </section>

      <section id="panel-wawancara" class="assess-panel" role="tabpanel" hidden>
        <div class="card">
          <div class="card-body"><p class="scale-note">${SCALE_WAW}</p></div>
        </div>
        <div class="card" id="komponen-list"></div>
        <div class="card">
          <div class="card-head"><h3>Catatan, Rekomendasi &amp; Critical Fail</h3></div>
          <div class="card-body">
            <label class="field"><span>Rekomendasi penilaian Anda</span>
              <select id="meta-rekomendasi" class="input">
                <option value="">— Pilih rekomendasi —</option>
                <option value="Direkomendasikan">Direkomendasikan</option>
                <option value="Direkomendasikan dengan pertimbangan">Direkomendasikan dengan pertimbangan</option>
                <option value="Tidak direkomendasikan">Tidak direkomendasikan</option>
              </select></label>
            <label class="field"><span>Catatan penguji</span>
              <textarea id="meta-catatan" class="input" rows="4" maxlength="2000"
                placeholder="Catatan kualitatif atas pelaksanaan uji…"></textarea></label>
            <label class="field-row">
              <input id="meta-critical" type="checkbox">
              <span>Tandai <strong>kesalahan kritis (critical fail)</strong> — peserta melakukan tindakan yang membahayakan keselamatan pasien. Tercatat terpisah dari nilai numerik.</span></label>
            <label class="field" id="critical-note-wrap" hidden><span>Keterangan critical fail (wajib)</span>
              <textarea id="meta-critical-note" class="input" rows="2" maxlength="1000"></textarea></label>
            <div id="critical-zero-warn"></div>
            <div id="meta-error"></div>
          </div>
        </div>
      </section>

      <aside class="summary-card" id="summary" aria-live="polite"></aside>
    </div>

    <div class="save-bar">
      <span id="save-status" class="muted small">Memuat…</span>
      <div class="row-actions">
        <button id="btn-save" class="btn btn-primary" ${locked ? "disabled" : ""}>Simpan sekarang</button>
      </div>
    </div>`;

  const $ = (sel) => container.querySelector(sel);
  const setTab = (tab) => {
    $("#panel-skill").hidden = tab !== "skill";
    $("#panel-wawancara").hidden = tab !== "wawancara";
    $("#tab-skill").classList.toggle("active", tab === "skill");
    $("#tab-wawancara").classList.toggle("active", tab === "wawancara");
  };
  $("#tab-skill").addEventListener("click", () => setTab("skill"));
  $("#tab-wawancara").addEventListener("click", () => setTab("wawancara"));
  setTab(initialTab);

  // ── perhitungan live ──
  function computeAll() {
    const skills = skillsTotals(skill.instrument.materi, indByMateri, scores.skill);
    const wawTot = wawancaraTotals(waw.instrument, scores.wawancara);
    const filledMeta = Boolean(metaState.rekomendasi);
    const mineSkillsComplete = skills.complete;
    const mineWawComplete = wawTot.complete;
    const na = finalNA(skills.total, wawTot.total, cfg.weights);
    const category = categoryOf(na, cfg.categories);
    const recom = systemRecommendation(na, metaState.critical_fail, cfg.rules);
    const complete = mineSkillsComplete && mineWawComplete && filledMeta;
    return { skills, wawTot, na, category, recom, complete };
  }

  function renderMateriList() {
    $("#materi-list").innerHTML = skill.instrument.materi.map((m) => {
      const inds = indByMateri.get(m.id) || [];
      return `
      <div class="card materi-card" data-materi="${esc(m.id)}">
        <div class="card-head row-between">
          <h3>${esc(m.name)}</h3>
          <div class="materi-meta"><span class="chip chip-navy">Bobot ${m.bobot}%</span>
            <span class="nilai-materi" data-materi-nilai="${esc(m.id)}">-</span></div>
        </div>
        <div class="card-body">
          ${inds.map((ind) => `
            <div class="indikator-row" data-ind="${esc(ind.id)}">
              <div class="indikator-text">${ind.is_critical ? '<span class="chip chip-red">K</span>' : ""} ${esc(ind.text)}</div>
              <div class="indikator-score" data-score-group="${esc(ind.id)}"></div>
            </div>`).join("")}
        </div>
      </div>`;
    }).join("");

    for (const ind of skill.instrument.indikator) {
      const holder = container.querySelector(`[data-score-group="${ind.id}"]`);
      attachScoreButtons(holder, "skill", ind.id, 0, 4, scores.skill[ind.id]);
    }
  }

  function renderKomponenList() {
    $("#komponen-list").innerHTML = `
      <div class="card-body">
        ${waw.instrument.map((k) => `
          <div class="indikator-row">
            <div class="indikator-text">${esc(k.text)}</div>
            <div class="indikator-score" data-score-group="${esc(k.id)}"></div>
          </div>`).join("")}
      </div>`;
    for (const k of waw.instrument) {
      const holder = container.querySelector(`[data-score-group="${k.id}"]`);
      attachScoreButtons(holder, "wawancara", k.id, 1, 5, scores.wawancara[k.id]);
    }
    $("#meta-rekomendasi").value = metaState.rekomendasi;
    $("#meta-catatan").value = metaState.catatan;
    $("#meta-critical").checked = metaState.critical_fail;
    $("#meta-critical-note").value = metaState.critical_note;
    $("#critical-note-wrap").hidden = !metaState.critical_fail;
  }

  function attachScoreButtons(holder, modul, id, min, max, current) {
    if (locked) {
      holder.innerHTML = current !== null && current !== undefined
        ? `<span class="score-readonly">Skor: <strong>${current}</strong></span>` : `<span class="muted small">Terkunci</span>`;
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "score-btns";
    wrap.setAttribute("role", "group");
    for (let v = min; v <= max; v++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "score-btn" + (current === v ? " active" : "");
      b.textContent = String(v);
      b.setAttribute("aria-label", `Skor ${v}`);
      b.addEventListener("click", () => {
        scores[modul][id] = v;
        wrap.querySelectorAll(".score-btn").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        if (modul === "skill" && v === 0) {
          const ind = skill.instrument.indikator.find((i) => i.id === id);
          if (ind?.is_critical) {
            toast("Butir kritis diberi skor 0 — pertimbangkan menandai critical fail pada tab Wawancara & Rekomendasi.", "warn", 4500);
          }
        }
        markDirty();
        updateSummary();
      });
      wrap.appendChild(b);
    }
    holder.appendChild(wrap);
  }

  function updateSummary() {
    const c = computeAll();
    for (const m of c.skills.perMateri) {
      const el = container.querySelector(`[data-materi-nilai="${m.id}"]`);
      if (el) el.textContent = m.value === null ? "belum lengkap" : "Nilai " + fmt2(m.value);
    }
    $("#summary").innerHTML = `
      <h3>Ringkasan nilai (live)</h3>
      <div class="sum-row"><span>Nilai Skills Test</span><strong>${fmt2(c.skills.total)}</strong></div>
      <div class="sum-row"><span>Nilai Wawancara</span><strong>${fmt2(c.wawTot.total)}</strong></div>
      <div class="sum-row sum-na"><span>Nilai Akhir</span><strong>${fmt2(c.na)}</strong></div>
      <div class="sum-row"><span>Kategori</span><strong>${esc(c.category || "-")}</strong></div>
      <div class="sum-row"><span>Rekomendasi sistem</span><strong>${esc(c.recom || "-")}</strong></div>
      ${metaState.critical_fail ? `<div class="sum-crit">Critical fail ditandai — tercatat terpisah dari nilai numerik${cfg.rules.critical_fail_policy === "force_not_recommended" ? " dan memaksa rekomendasi tidak direkomendasikan." : "."}</div>` : ""}
      <div class="sum-note muted small">NA = Skills x ${cfg.weights.skills}% + Wawancara x ${cfg.weights.wawancara}%.<br>
      Penilaian Anda: skills ${filledCount(scores.skill)}/${skill.instrument.indikator.length}, wawancara ${filledCount(scores.wawancara)}/${waw.instrument.length}${metaState.rekomendasi ? ", rekomendasi ✓" : ", rekomendasi belum diisi"}.</div>
      ${c.complete ? "" : `<div class="sum-todo">Lengkapi seluruh skor${metaState.rekomendasi ? "" : " dan rekomendasi"} agar hasil dapat dihitung bersama penguji lain (wajib ${cfg.requiredAssessors} penguji).</div>`}`;

    $("#head-status").innerHTML = `
      <span class="chip ${locked ? "chip-red" : c.complete ? "chip-teal" : "chip-gray"}">
        ${locked ? "Hasil dikunci" : c.complete ? "Penilaian Anda lengkap" : "Penilaian belum lengkap"}</span>`;
  }

  const filledCount = (m) => Object.values(m).filter((v) => v !== null && v !== undefined).length;

  // ── penyimpanan otomatis ──
  const setSaveStatus = (text, cls = "") => {
    const el = $("#save-status");
    el.textContent = text;
    el.className = "small " + cls;
  };

  async function persist() {
    if (!dirty || saving || locked) return;
    saving = true;
    setSaveStatus("Menyimpan…", "muted");
    try {
      const c = computeAll();
      await Promise.all([
        api.put(`/api/assessor/skill/${pesertaId}`, { scores: { ...scores.skill } }),
        api.put(`/api/assessor/wawancara/${pesertaId}`, { scores: { ...scores.wawancara } }),
        api.put(`/api/assessor/meta/${pesertaId}`, {
          catatan: metaState.catatan || null,
          rekomendasi: metaState.rekomendasi || null,
          critical_fail: metaState.critical_fail,
          critical_note: metaState.critical_note || null,
        }),
      ]);
      dirty = false;
      saving = false;
      setSaveStatus("Tersimpan otomatis " + nowClock(), "save-ok");
      void c;
    } catch (err) {
      saving = false;
      if (isOfflineError(err) || (err instanceof ApiError && err.status === 0)) {
        setSaveStatus("Server tidak terjangkau — mencoba ulang otomatis…", "save-warn");
        scheduleRetry();
      } else if (err.status === 423) {
        setSaveStatus("", "");
        toast("Hasil sudah dikunci — perubahan tidak dapat disimpan.", "warn");
        location.reload();
      } else {
        setSaveStatus("Gagal menyimpan: " + err.message, "save-warn");
      }
    }
  }
  const autosave = debounce(() => persist(), 900);
  let retryTimer = null;
  function scheduleRetry() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; persist(); }, 5000);
  }
  function markDirty() {
    dirty = true;
    setSaveStatus("Ada perubahan — menyimpan otomatis…", "muted");
    autosave();
  }

  $("#btn-save").addEventListener("click", () => persist());
  $("#meta-rekomendasi").addEventListener("change", (e) => {
    metaState.rekomendasi = e.target.value; markDirty(); updateSummary();
  });
  $("#meta-catatan").addEventListener("input", (e) => { metaState.catatan = e.target.value; markDirty(); });
  $("#meta-critical").addEventListener("change", (e) => {
    metaState.critical_fail = e.target.checked;
    $("#critical-note-wrap").hidden = !e.target.checked;
    if (!e.target.checked) metaState.critical_note = "";
    markDirty(); updateSummary();
  });
  $("#meta-critical-note").addEventListener("input", (e) => { metaState.critical_note = e.target.value; markDirty(); });

  window.addEventListener("beforeunload", (e) => {
    if (dirty) { e.preventDefault(); e.returnValue = ""; }
  });

  renderMateriList();
  renderKomponenList();
  updateSummary();
  setSaveStatus(locked ? "Hasil dikunci — hanya lihat" : dirty ? "Ada perubahan…" : "Semua tersimpan", dirty ? "muted" : "save-ok");

  // peringatan butir kritis bernilai 0
  const zeroCrit = meta.criticalIndikator?.filter((i) => i.scored_zero) || [];
  if (zeroCrit.length && !metaState.critical_fail && !locked) {
    $("#critical-zero-warn").innerHTML = `
      <div class="notice notice-amber">Ada ${zeroCrit.length} indikator kritis bernilai 0: ${zeroCrit.map((z) => esc(z.text)).join("; ")}.
      Pertimbangkan menandai critical fail.</div>`;
  }
  void fmtDateTime;
}
