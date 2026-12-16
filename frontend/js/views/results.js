/** TEST - View hasil penilaian: daftar, detail per penguji, kunci/koreksi (admin), unduh PDF. */
import { api, ApiError } from "../api.js";
import {
  esc, toast, fmtDateTime, spinner, errorBox, emptyState, statusChip,
  critBadge, confirmDialog, openModal,
} from "../ui.js";
import { fmt2 } from "../calc.js";
import { state } from "../main.js";

export async function renderResults(container) {
  container.innerHTML = spinner("Memuat hasil…");
  const isAdmin = state.user.role === "superadmin";
  let data;
  try {
    data = isAdmin ? await api.get("/api/admin/results") : await api.get("/api/assessor/results");
  } catch (err) {
    container.innerHTML = errorBox(err.message);
    return;
  }
  const rows = data.results || [];
  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>Hasil Penilaian</h2>
        <p class="muted">${isAdmin ? "Seluruh peserta dan hasil agregat antar penguji." : "Hasil penilaian yang Anda isi, beserta agregat bila penguji wajib sudah lengkap."}</p></div>
      <input id="hasil-search" class="input" type="search" placeholder="Cari peserta…" aria-label="Cari peserta">
    </div>
    <div class="card"><div class="table-wrap" id="hasil-table"></div></div>`;

  const draw = () => {
    const q = (container.querySelector("#hasil-search")?.value || "").toLowerCase().trim();
    let list = rows;
    if (q) list = rows.filter((r) => [r.full_name, r.reg_no, r.profesi].some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#hasil-table");
    if (!list.length) { el.innerHTML = emptyState("Belum ada hasil penilaian."); return; }

    if (isAdmin) {
      el.innerHTML = `
        <table class="table">
          <thead><tr><th>Peserta</th><th>No. Registrasi</th><th>Status</th><th>Skills</th><th>Wawancara</th>
            <th>Nilai Akhir</th><th>Kategori</th><th>Rekomendasi</th><th></th></tr></thead>
          <tbody>
            ${list.map((r) => `
              <tr>
                <td><strong>${esc(r.full_name)}</strong>${critBadge(r.criticalFail)}
                  <div class="muted small">${esc(r.assessors?.join(", ") || "-")}</div></td>
                <td>${esc(r.reg_no)}</td>
                <td>${statusChip(r.status)}<div class="muted small">${r.completedCount}/${r.requiredAssessors}</div></td>
                <td class="num">${fmt2(r.skills)}</td>
                <td class="num">${fmt2(r.wawancara)}</td>
                <td class="num"><strong>${fmt2(r.aggregate?.na ?? null)}</strong></td>
                <td>${esc(r.aggregate?.category || r.category || "-")}</td>
                <td class="small">${esc(r.aggregate?.recommendation || "-")}</td>
                <td class="row-actions">
                  <a class="btn btn-sm btn-ghost" href="#/hasil/${esc(r.id)}">Detail</a>
                  ${r.status !== "pending" ? `<button class="btn btn-sm btn-secondary act-pdf" data-id="${esc(r.id)}" data-name="${esc(r.full_name)}" data-reg="${esc(r.reg_no)}">PDF</button>` : ""}
                  ${r.status === "final" ? `<button class="btn btn-sm btn-primary act-lock" data-id="${esc(r.id)}" data-name="${esc(r.full_name)}">Kunci</button>` : ""}
                  ${r.status === "locked" ? `<button class="btn btn-sm btn-warn act-unlock" data-id="${esc(r.id)}">Buka kunci</button>` : ""}
                </td>
              </tr>`).join("")}
          </tbody>
        </table>`;
      wireAdminActions(container, draw);
    } else {
      el.innerHTML = `
        <table class="table">
          <thead><tr><th>Peserta</th><th>Skills (Anda)</th><th>Wawancara (Anda)</th><th>NA (Anda)</th>
            <th>Agregat</th><th>Kategori</th><th></th></tr></thead>
          <tbody>
            ${list.map((r) => `
              <tr>
                <td><strong>${esc(r.full_name)}</strong>${r.my?.critical_fail ? " " + critBadge(true) : ""}
                  <div class="muted small">${esc(r.reg_no)} • ${statusChip(r.status)}</div></td>
                <td class="num">${fmt2(r.my?.skills ?? null)}</td>
                <td class="num">${fmt2(r.my?.wawancara ?? null)}</td>
                <td class="num">${fmt2(r.my?.na ?? null)}</td>
                <td class="num">${r.aggregate ? `<strong>${fmt2(r.aggregate.na)}</strong>` : `<span class="muted small">menunggu penguji lain</span>`}</td>
                <td>${esc(r.aggregate?.category || "-")}</td>
                <td class="row-actions">
                  <a class="btn btn-sm btn-ghost" href="#/hasil/${esc(r.id)}">Detail</a>
                  ${r.my?.complete ? `<button class="btn btn-sm btn-secondary act-pdf" data-id="${esc(r.id)}" data-name="${esc(r.full_name)}" data-reg="${esc(r.reg_no)}">PDF</button>` : ""}
                </td>
              </tr>`).join("")}
          </tbody>
        </table>`;
      wirePdfButtons(container);
    }
  };
  draw();
  container.querySelector("#hasil-search").addEventListener("input", draw);
}

function wirePdfButtons(container) {
  container.querySelectorAll(".act-pdf").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await api.downloadPdf(b.dataset.id, `Berita_Acara_Hasil_Penilaian_${b.dataset.reg}.pdf`);
        toast("PDF diunduh.", "ok");
      } catch (err) {
        toast(err.message, "warn");
      }
      b.disabled = false;
    }));
}

function wireAdminActions(container, redraw) {
  wirePdfButtons(container);
  container.querySelectorAll(".act-lock").forEach((b) =>
    b.addEventListener("click", async () => {
      const ok = await confirmDialog("Kunci hasil penilaian",
        `Hasil ${b.dataset.name} akan DIKUNCI: tim rekrutmen tidak dapat mengubah skor lagi dan nilai disimpan sebagai snapshot sah. Lanjutkan?`,
        "Ya, kunci hasil");
      if (!ok) return;
      try {
        await api.post(`/api/admin/results/${b.dataset.id}/lock`, {});
        toast("Hasil dikunci.", "ok");
        redraw();
      } catch (err) { toast(err.message, "warn"); }
    }));
  container.querySelectorAll(".act-unlock").forEach((b) =>
    b.addEventListener("click", () => {
      openModal({
        title: "Buka kunci hasil penilaian",
        body: `
          <p class="confirm-text">Pembukaan kunci memungkinkan tim rekrutmen mengubah skor kembali. Seluruh tindakan ini tercatat di audit log.</p>
          <label class="field"><span>Alasan (wajib, minimal 5 karakter)</span>
            <textarea id="unlock-reason" class="input" rows="3" maxlength="300"></textarea></label>
          <div id="unlock-error"></div>`,
        actions: [
          { label: "Batal", className: "btn-ghost" },
          {
            label: "Buka kunci", className: "btn-warn",
            onClick: async (close, overlay) => {
              const reason = overlay.querySelector("#unlock-reason").value.trim();
              try {
                await api.post(`/api/admin/results/${b.dataset.id}/unlock`, { reason });
                toast("Kunci dibuka. Tercatat di audit log.", "ok");
                close();
                redraw();
              } catch (err) {
                overlay.querySelector("#unlock-error").innerHTML = errorBox(err.message);
              }
            },
          },
        ],
      });
    }));
}

// ── Detail satu peserta ─────────────────────────────────────────────────────
export async function renderResultDetail(container, pesertaId) {
  container.innerHTML = spinner("Memuat detail…");
  const isAdmin = state.user.role === "superadmin";
  let a;
  try {
    if (isAdmin) {
      a = (await api.get(`/api/admin/results/${pesertaId}`)).assessment;
    } else {
      // assessor memakai endpoint hasil sendiri untuk detail ringkas
      const list = (await api.get("/api/assessor/results")).results;
      const row = list.find((x) => x.id === pesertaId);
      if (!row) throw new ApiError(404, "NOT_FOUND", "Anda belum menilai peserta ini");
      a = { peserta: row, status: row.status, avg: row.aggregate, assessors: null, critical: { criticalFail: row.my?.critical_fail }, requiredAssessors: "-", completedCount: "-" };
    }
  } catch (err) {
    container.innerHTML = errorBox(err.message);
    return;
  }

  const p = a.peserta;
  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div>
        <a href="#/hasil" class="backlink">&larr; Daftar hasil</a>
        <h2>${esc(p.full_name)}</h2>
        <p class="muted">${esc(p.reg_no)} • ${esc(p.profesi)}${p.formasi ? " • " + esc(p.formasi) : ""}${p.unit_penempatan ? " • " + esc(p.unit_penempatan) : ""}</p>
      </div>
      <div class="row-actions">
        ${a.status && a.status !== "pending" ? `<button id="btn-pdf" class="btn btn-secondary">Unduh PDF</button>` : ""}
        ${isAdmin && a.status === "final" ? `<button id="btn-lock" class="btn btn-primary">Kunci hasil</button>` : ""}
        ${isAdmin && a.status === "locked" ? `<button id="btn-unlock" class="btn btn-warn">Buka kunci</button>` : ""}
      </div>
    </div>
    <div class="stat-grid compact">
      <div class="stat-card"><div><div class="stat-num">${statusChip(a.status || "pending")}</div><div class="stat-label">Status</div></div></div>
      <div class="stat-card"><div><div class="stat-num">${fmt2(a.avg?.skills ?? null)}</div><div class="stat-label">Nilai Skills Test</div></div></div>
      <div class="stat-card"><div><div class="stat-num">${fmt2(a.avg?.wawancara ?? null)}</div><div class="stat-label">Nilai Wawancara</div></div></div>
      <div class="stat-card"><div><div class="stat-num h-teal">${fmt2(a.avg?.na ?? null)}</div><div class="stat-label">Nilai Akhir</div></div></div>
      <div class="stat-card"><div><div class="stat-num">${esc(a.avg?.category || "-")}</div><div class="stat-label">Kategori</div></div></div>
    </div>

    ${a.critical?.criticalFail ? `
      <div class="notice notice-red"><strong>Critical fail tercatat.</strong>
        ${(a.critical.notes || []).map((n) => `<div class="small">${esc(n.assessor)}: ${esc(n.note || "-")}</div>`).join("")}
      </div>` : ""}

    ${isAdmin && a.assessors ? `
    <div class="card">
      <div class="card-head row-between"><h3>Penilaian per penguji</h3>
        <span class="muted small">Wajib ${esc(String(a.requiredAssessors))} penguji • lengkap ${esc(String(a.completedCount))}</span></div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Penguji</th><th>Skills</th><th>Wawancara</th><th>NA</th><th>Lengkap</th>
            <th>Rekomendasi penguji</th><th>Aktivitas terakhir</th><th></th></tr></thead>
          <tbody>
            ${a.assessors.map((x) => `
              <tr>
                <td><strong>${esc(x.assessor_name)}</strong><div class="muted small">${esc(x.assessor_nip || "")}</div></td>
                <td class="num">${fmt2(x.skills?.total ?? null)}</td>
                <td class="num">${fmt2(x.wawancara?.total ?? null)}</td>
                <td class="num">${fmt2(x.na ?? null)}</td>
                <td>${x.complete ? '<span class="chip chip-teal">Lengkap</span>' : '<span class="chip chip-gray">Belum</span>'}</td>
                <td class="small">${esc(x.meta?.rekomendasi || "-")}${x.meta?.critical_fail ? " " + critBadge(true) : ""}</td>
                <td class="small muted">${esc(fmtDateTime(x.last_activity))}</td>
                <td><button class="btn btn-sm btn-ghost act-correct" data-id="${esc(x.assessor_id)}">Koreksi</button></td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
      ${a.avg?.perMateri ? `
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Materi uji</th><th>Bobot</th><th>Skor rata-rata</th><th>Nilai</th></tr></thead>
          <tbody>${a.avg.perMateri.map((m) => `
            <tr><td>${esc(m.name)}</td><td class="num">${m.bobot}%</td>
            <td class="num">${m.raw === null || m.raw === undefined ? "-" : fmt2(m.raw) + " / 4"}</td>
            <td class="num">${fmt2(m.value)}</td></tr>`).join("")}</tbody>
        </table>
      </div>` : ""}
      ${a.result?.locked_at ? `<div class="card-body"><p class="muted small">Dikunci: ${esc(fmtDateTime(a.result.locked_at))}. Snapshot nilai terkunci tersimpan sebagai arsip sah.</p></div>` : ""}
    </div>` : ""}
    <div id="correct-slot"></div>`;

  const pdfBtn = container.querySelector("#btn-pdf");
  if (pdfBtn) pdfBtn.addEventListener("click", async () => {
    pdfBtn.disabled = true;
    try {
      await api.downloadPdf(pesertaId, `Berita_Acara_Hasil_Penilaian_${String(p.reg_no).replace(/[^A-Za-z0-9_-]/g, "_")}.pdf`);
      toast("PDF diunduh.", "ok");
    } catch (err) { toast(err.message, "warn"); }
    pdfBtn.disabled = false;
  });
  const lockBtn = container.querySelector("#btn-lock");
  if (lockBtn) lockBtn.addEventListener("click", async () => {
    const ok = await confirmDialog("Kunci hasil", "Kunci hasil penilaian peserta ini?", "Ya, kunci");
    if (!ok) return;
    try { await api.post(`/api/admin/results/${pesertaId}/lock`, {}); toast("Terkunci.", "ok"); renderResultDetail(container, pesertaId); }
    catch (err) { toast(err.message, "warn"); }
  });
  const unlockBtn = container.querySelector("#btn-unlock");
  if (unlockBtn) unlockBtn.addEventListener("click", () => {
    openModal({
      title: "Buka kunci hasil",
      body: `<label class="field"><span>Alasan (wajib)</span>
        <textarea id="ul-reason" class="input" rows="3"></textarea></label><div id="ul-err"></div>`,
      actions: [
        { label: "Batal", className: "btn-ghost" },
        {
          label: "Buka kunci", className: "btn-warn",
          onClick: async (close, overlay) => {
            try {
              await api.post(`/api/admin/results/${pesertaId}/unlock`, { reason: overlay.querySelector("#ul-reason").value.trim() });
              close();
              renderResultDetail(container, pesertaId);
            } catch (err) { overlay.querySelector("#ul-err").innerHTML = errorBox(err.message); }
          },
        },
      ],
    });
  });
  container.querySelectorAll(".act-correct").forEach((b) =>
    b.addEventListener("click", () => correctionModal(container, pesertaId, a, b.dataset.id)));

  function correctionModal(containerEl, pid, assessment, assessorId) {
    const asr = assessment.assessors.find((x) => x.assessor_id === assessorId);
    openModal({
      title: `Koreksi skor — ${asr.assessor_name}`,
      wide: true,
      body: `
        <p class="confirm-text">Koreksi skor oleh superadmin wajib disertai alasan dan tercatat di audit log (nilai lama → baru).</p>
        <div class="field-row wrap">
          <label class="field"><span>Modul</span>
            <select id="c-module" class="input"><option value="skill">Skills Test</option><option value="wawancara">Wawancara</option></select></label>
          <label class="field"><span>Butir / komponen</span>
            <select id="c-target" class="input"></select></label>
          <label class="field"><span>Nilai baru</span>
            <input id="c-score" class="input" type="number" min="0" max="4"></label>
        </div>
        <label class="field"><span>Alasan koreksi (wajib, minimal 5 karakter)</span>
          <textarea id="c-reason" class="input" rows="2" maxlength="300"></textarea></label>
        <div id="c-err"></div>`,
      actions: [
        { label: "Batal", className: "btn-ghost" },
        {
          label: "Terapkan koreksi", className: "btn-warn",
          onClick: async (close, overlay) => {
            try {
              await api.post("/api/admin/corrections", {
                peserta_id: pid, module: overlay.querySelector("#c-module").value,
                target_id: overlay.querySelector("#c-target").value,
                assessor_id: assessorId,
                new_score: Number(overlay.querySelector("#c-score").value),
                reason: overlay.querySelector("#c-reason").value.trim(),
              });
              toast("Koreksi diterapkan dan tercatat di audit log.", "ok");
              close();
              renderResultDetail(containerEl, pid);
            } catch (err) {
              overlay.querySelector("#c-err").innerHTML = errorBox(err.message);
            }
          },
        },
      ],
      onClose: null,
    });
    const overlay = document.querySelector("#modal-root .modal:last-of-type");
    if (!overlay) return;
    const moduleSel = overlay.querySelector("#c-module");
    const targetSel = overlay.querySelector("#c-target");
    const scoreInput = overlay.querySelector("#c-score");
    const fillTargets = async () => {
      const modul = moduleSel.value;
      const det = (await api.get(`/api/admin/results/${pid}`)).assessment;
      const asr2 = det.assessors.find((x) => x.assessor_id === assessorId);
      targetSel.innerHTML = "";
      scoreInput.max = modul === "skill" ? 4 : 5;
      scoreInput.min = modul === "skill" ? 0 : 1;
      if (modul === "skill") {
        const indikator = det.instrument?.skillIndikator || [];
        for (const m of det.instrument?.skillMateri || []) {
          const inds = indikator.filter((i) => i.materi_id === m.id && i.is_active);
          if (!inds.length) continue;
          const og = document.createElement("optgroup");
          og.label = m.name;
          for (const it of inds) {
            const op = document.createElement("option");
            op.value = it.id;
            op.textContent = `${it.is_critical ? "[K] " : ""}${it.text}${asr2 ? ` (skor: ${asr2.skillMap?.[it.id] ?? "-"})` : ""}`;
            og.appendChild(op);
          }
          targetSel.appendChild(og);
        }
      } else {
        for (const k of det.instrument?.wawancaraKomponen || []) {
          if (!k.is_active) continue;
          const op = document.createElement("option");
          op.value = k.id;
          op.textContent = `${k.text}${asr2 ? ` (skor: ${asr2.wawMap?.[k.id] ?? "-"})` : ""}`;
          targetSel.appendChild(op);
        }
      }
    };
    moduleSel.addEventListener("change", fillTargets);
    fillTargets().catch(() => {});
  }
}

export async function renderDownloadPage(container) {
  container.innerHTML = spinner("Memuat…");
  const isAdmin = state.user.role === "superadmin";
  let data;
  try {
    data = isAdmin ? await api.get("/api/admin/results") : await api.get("/api/assessor/results");
  } catch (err) { container.innerHTML = errorBox(err.message); return; }
  const rows = (data.results || []).filter((r) => isAdmin
    ? (r.status !== "pending" && r.na !== null)
    : r.my?.complete);
  container.innerHTML = `
    <div class="page-head"><h2>Download PDF</h2>
      <p class="muted">Berita acara hasil penilaian (A4) dengan identitas penguji dan ruang tanda tangan basah.</p></div>
    <div class="card"><div class="table-wrap">
      ${rows.length ? `
      <table class="table">
        <thead><tr><th>Peserta</th><th>No. Registrasi</th><th>Nilai Akhir</th><th>Status</th><th></th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr>
            <td><strong>${esc(r.full_name)}</strong></td>
            <td>${esc(r.reg_no)}</td>
            <td class="num">${fmt2(r.aggregate?.na ?? r.na)}</td>
            <td>${statusChip(r.status || (r.aggregate ? "final" : "pending"))}</td>
            <td><button class="btn btn-sm btn-primary act-pdf" data-id="${esc(r.id)}" data-reg="${esc(r.reg_no)}">Unduh PDF</button></td>
          </tr>`).join("")}</tbody>
      </table>` : emptyState(isAdmin
        ? "Belum ada penilaian lengkap untuk dibuatkan PDF."
        : "Lengkapi penilaian Anda terlebih dahulu untuk mengunduh PDF.")}
    </div></div>`;
  wirePdfButtons(container);
}
