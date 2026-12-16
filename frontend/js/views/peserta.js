/** TEST - View daftar/data peserta (admin: CRUD; assessor: akses penilaian). */
import { api } from "../api.js";
import { esc, toast, openModal, confirmDialog, spinner, errorBox, emptyState, statusChip } from "../ui.js";
import { state } from "../main.js";

export async function renderPeserta(container) {
  container.innerHTML = spinner("Memuat peserta…");
  const isAdmin = state.user.role === "superadmin";
  let data;
  try {
    data = isAdmin
      ? await api.get("/api/admin/peserta")
      : await api.get("/api/assessor/participants");
  } catch (err) {
    container.innerHTML = errorBox(err.message);
    return;
  }

  container.innerHTML = `
    <div class="page-head row-between">
      <div><h2>${isAdmin ? "Data Peserta" : "Daftar Peserta"}</h2>
        <p class="muted">${isAdmin ? "Kelola peserta seleksi (nama, nomor registrasi, profesi, formasi, unit penempatan)." : "Pilih peserta untuk mengisi skor penilaian."}</p></div>
      ${isAdmin ? `<button id="btn-add" class="btn btn-primary">+ Tambah Peserta</button>` : ""}
    </div>
    <div class="card">
      <div class="card-body">
        <input id="peserta-search" class="input" type="search"
          placeholder="Cari nama, nomor registrasi, profesi, atau unit penempatan…" aria-label="Cari peserta">
      </div>
      <div class="table-wrap" id="peserta-table">${spinner()}</div>
    </div>`;

  if (isAdmin) {
    container.querySelector("#btn-add").addEventListener("click", () => pesertaModal(container, null, renderAll));
  }

  const tableEl = container.querySelector("#peserta-table");
  const renderAll = async () => {
    // muat ulang dari server (tetap sinkron, tanpa localStorage)
    try {
      data = isAdmin
        ? await api.get("/api/admin/peserta")
        : await api.get("/api/assessor/participants");
    } catch (err) { tableEl.innerHTML = errorBox(err.message); return; }
    drawTable();
  };

  const drawTable = () => {
    const q = (container.querySelector("#peserta-search")?.value || "").toLowerCase().trim();
    let rows = data.peserta || [];
    if (q) rows = rows.filter((p) =>
      [p.full_name, p.reg_no, p.profesi, p.formasi, p.unit_penempatan]
        .some((v) => String(v || "").toLowerCase().includes(q)));
    if (!rows.length) { tableEl.innerHTML = emptyState("Tidak ada peserta."); return; }

    tableEl.innerHTML = `
      <table class="table">
        <thead><tr>
          <th>Peserta</th><th>No. Registrasi</th><th>Profesi</th><th>Formasi / Unit</th>
          ${isAdmin ? "<th>Status data</th>" : "<th>Progres penilaian Anda</th>"}
          <th></th>
        </tr></thead>
        <tbody>
        ${rows.map((p) => {
          if (isAdmin) {
            return `<tr>
              <td><strong>${esc(p.full_name)}</strong></td>
              <td>${esc(p.reg_no)}</td>
              <td>${esc(p.profesi)}</td>
              <td>${esc(p.formasi || "-")}<div class="muted small">${esc(p.unit_penempatan || "")}</div></td>
              <td>${p.is_active ? '<span class="chip chip-teal">Aktif</span>' : '<span class="chip chip-gray">Nonaktif</span>'}</td>
              <td class="row-actions">
                <button class="btn btn-sm btn-ghost act-edit" data-id="${esc(p.id)}">Ubah</button>
                <a class="btn btn-sm btn-ghost" href="#/hasil/${esc(p.id)}">Hasil</a>
              </td>
            </tr>`;
          }
          const my = p.my || {};
          const prog = [my.skillFilled ?? 0, my.skillTotal ?? 0].join("/");
          const progW = [my.wawancaraFilled ?? 0, my.wawancaraTotal ?? 0].join("/");
          return `<tr>
            <td><strong>${esc(p.full_name)}</strong>${p.criticalFail ? ' <span class="chip chip-red">Critical fail</span>' : ""}</td>
            <td>${esc(p.reg_no)}</td>
            <td>${esc(p.profesi)}</td>
            <td>${esc(p.formasi || "-")}<div class="muted small">${esc(p.unit_penempatan || "")}</div></td>
            <td>
              <span class="chip ${my.skillFilled === my.skillTotal ? "chip-teal" : "chip-gray"}">Skills ${prog}</span>
              <span class="chip ${my.wawancaraFilled === my.wawancaraTotal ? "chip-teal" : "chip-gray"}">Wawancara ${progW}</span>
              ${my.hasMeta ? '<span class="chip chip-blue">Rekomendasi ✓</span>' : ""}
            </td>
            <td class="row-actions">
              <a class="btn btn-sm btn-primary" href="#/assess/skill/${esc(p.id)}">Skills</a>
              <a class="btn btn-sm btn-secondary" href="#/assess/wawancara/${esc(p.id)}">Wawancara</a>
            </td>
          </tr>`;
        }).join("")}
        </tbody>
      </table>`;

    if (isAdmin) {
      tableEl.querySelectorAll(".act-edit").forEach((b) =>
        b.addEventListener("click", () => {
          const p = (data.peserta || []).find((x) => x.id === b.dataset.id);
          pesertaModal(container, p, renderAll);
        }));
    }
  };

  drawTable();
  container.querySelector("#peserta-search").addEventListener("input", drawTable);
}

function pesertaModal(container, p, onSaved) {
  const isEdit = Boolean(p);
  openModal({
    title: isEdit ? `Ubah peserta — ${p.reg_no}` : "Tambah peserta",
    body: `
      <label class="field"><span>Nomor registrasi *</span>
        <input id="f-reg" class="input" value="${esc(p?.reg_no || "")}" maxlength="40"></label>
      <label class="field"><span>Nama lengkap *</span>
        <input id="f-nama" class="input" value="${esc(p?.full_name || "")}" maxlength="120"></label>
      <label class="field"><span>Profesi *</span>
        <input id="f-profesi" class="input" value="${esc(p?.profesi || "Perawat")}" maxlength="120"></label>
      <label class="field"><span>Formasi</span>
        <input id="f-formasi" class="input" value="${esc(p?.formasi || "")}" maxlength="120" placeholder="mis. Perawat PSC 119"></label>
      <label class="field"><span>Unit penempatan</span>
        <input id="f-unit" class="input" value="${esc(p?.unit_penempatan || "")}" maxlength="120"></label>
      ${isEdit ? `
      <label class="field-row"><input id="f-active" type="checkbox" ${p.is_active ? "checked" : ""}>
        <span>Peserta aktif (nonaktif menyembunyikan dari daftar penilaian)</span></label>` : ""}
      <div id="p-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost", onClick: (close) => close() },
      {
        label: isEdit ? "Simpan perubahan" : "Simpan peserta",
        className: "btn-primary",
        onClick: async (close, overlay) => {
          const g = (id) => overlay.querySelector(id).value.trim();
          const body = {
            reg_no: g("#f-reg"), full_name: g("#f-nama"),
            profesi: g("#f-profesi"), formasi: g("#f-formasi"), unit_penempatan: g("#f-unit"),
          };
          if (isEdit) body.is_active = overlay.querySelector("#f-active").checked;
          try {
            if (isEdit) await api.put(`/api/admin/peserta/${p.id}`, body);
            else await api.post("/api/admin/peserta", body);
            toast(isEdit ? "Perubahan peserta tersimpan." : "Peserta ditambahkan.", "ok");
            close();
            onSaved();
          } catch (err) {
            overlay.querySelector("#p-error").innerHTML = errorBox(err.message);
          }
        },
      },
    ],
  });
}
