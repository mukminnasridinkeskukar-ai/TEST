/** TEST - View dashboard (peran-sadar): kartu statistik, rekap profesi, aktivitas, pencarian. */
import { api } from "../api.js";
import { esc, fmtDateTime, spinner, errorBox, statusChip, critBadge, emptyState } from "../ui.js";
import { fmt2 } from "../calc.js";
import { state } from "../main.js";

export async function renderDashboard(container) {
  container.innerHTML = spinner("Memuat dashboard…");
  let data;
  try {
    data = await api.get("/api/dashboard");
  } catch (err) {
    container.innerHTML = errorBox(err.message);
    return;
  }
  const t = data.totals || {};
  const isAdmin = state.user.role === "superadmin";

  container.innerHTML = `
    <div class="page-head">
      <h2>Dashboard Penilaian</h2>
      <p class="muted">Ringkasan pelaksanaan ${esc(state.publicConfig?.kegiatan_nama || "seleksi tenaga kesehatan")}</p>
    </div>

    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-icon i-navy" aria-hidden="true"></div>
        <div><div class="stat-num" id="st-total">${t.peserta ?? 0}</div><div class="stat-label">Total peserta</div></div>
      </div>
      <div class="stat-card">
        <div class="stat-icon i-teal" aria-hidden="true"></div>
        <div><div class="stat-num" id="st-done">${t.sudahDinilai ?? 0}</div><div class="stat-label">Sudah dinilai</div></div>
      </div>
      <div class="stat-card">
        <div class="stat-icon i-amber" aria-hidden="true"></div>
        <div><div class="stat-num" id="st-todo">${t.belumDinilai ?? 0}</div><div class="stat-label">Belum dinilai</div></div>
      </div>
      <div class="stat-card">
        <div class="stat-icon i-green" aria-hidden="true"></div>
        <div><div class="stat-num">${t.selesai ?? 0}</div><div class="stat-label">Hasil dikunci</div></div>
      </div>
      <div class="stat-card">
        <div class="stat-icon i-blue" aria-hidden="true"></div>
        <div><div class="stat-num" id="st-avg">${t.rataNa === null || t.rataNa === undefined ? "-" : fmt2(t.rataNa)}</div><div class="stat-label">Rata-rata nilai akhir</div></div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3>Cari peserta</h3>
      </div>
      <div class="card-body">
        <input id="dash-search" class="input" type="search"
          placeholder="Cari nama, nomor registrasi, profesi, atau unit penempatan…" aria-label="Cari peserta">
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Daftar peserta & status penilaian</h3></div>
      <div class="table-wrap" id="dash-table"></div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Rekapitulasi per profesi/formasi</h3></div>
      <div class="table-wrap" id="dash-profesi"></div>
    </div>

    ${isAdmin ? `
    <div class="card">
      <div class="card-head"><h3>Aktivitas penilaian terbaru</h3></div>
      <div class="table-wrap" id="dash-recent"></div>
    </div>` : ""}
  `;

  // tabel peserta dengan filter klien
  const renderTable = () => {
    const q = (container.querySelector("#dash-search")?.value || "").toLowerCase().trim();
    const rows = (data.peserta || []).filter((p) =>
      !q || [p.full_name, p.reg_no, p.profesi, p.unit_penempatan, p.formasi]
        .some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#dash-table");
    if (!rows.length) { el.innerHTML = emptyState("Tidak ada peserta yang cocok. Peserta ditambahkan oleh superadmin di menu Data Peserta."); return; }
    el.innerHTML = `
      <table class="table">
        <thead><tr>
          <th>Peserta</th><th>No. Registrasi</th><th>Profesi / Formasi</th>
          <th>Status</th><th>Nilai Akhir</th><th>Kategori</th><th></th>
        </tr></thead>
        <tbody>
          ${rows.map((p) => `
            <tr>
              <td><strong>${esc(p.full_name)}</strong>${critBadge(p.criticalFail)}</td>
              <td>${esc(p.reg_no)}</td>
              <td>${esc(p.profesi)}<br><span class="muted small">${esc(p.formasi || "")}</span></td>
              <td>${statusChip(p.status)}<div class="muted small">${p.completedCount}/${p.requiredAssessors} penguji</div></td>
              <td class="num">${fmt2(p.na)}</td>
              <td>${esc(p.category || "-")}</td>
              <td><a class="btn btn-sm btn-ghost" href="#/hasil/${esc(p.id)}">Detail</a></td>
            </tr>`).join("")}
        </tbody>
      </table>`;
  };
  renderTable();
  container.querySelector("#dash-search").addEventListener("input", renderTable);

  // rekap profesi
  const prof = data.byProfesi || [];
  container.querySelector("#dash-profesi").innerHTML = prof.length ? `
    <table class="table">
      <thead><tr><th>Profesi</th><th>Total</th><th>Dinilai</th><th>Rata-rata NA</th></tr></thead>
      <tbody>${prof.map((g) => `
        <tr><td>${esc(g.profesi)}</td><td class="num">${g.total}</td><td class="num">${g.dinilai}</td>
        <td class="num">${g.rata === null || g.rata === undefined ? "-" : fmt2(g.rata)}</td></tr>`).join("")}
      </tbody>
    </table>` : emptyState("Belum ada data profesi.");

  if (isAdmin) {
    const rec = data.recent || [];
    container.querySelector("#dash-recent").innerHTML = rec.length ? `
      <table class="table">
        <thead><tr><th>Waktu</th><th>Pengguna</th><th>Aktivitas</th><th>Objek</th></tr></thead>
        <tbody>${rec.map((r) => `
          <tr>
            <td class="small">${esc(fmtDateTime(r.created_at))}</td>
            <td>${esc(r.actor_name || "-")}</td>
            <td><span class="chip chip-gray">${esc(r.action)}</span></td>
            <td class="small muted">${esc(r.entity || "")} ${esc(r.entity_id ? String(r.entity_id).slice(0, 8) : "")}</td>
          </tr>`).join("")}
        </tbody>
      </table>` : emptyState("Belum ada aktivitas tercatat.");
  }
}
