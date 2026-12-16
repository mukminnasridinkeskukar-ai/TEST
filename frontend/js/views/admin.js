/**
 * TEST - View SUPERADMIN: Manajemen Users, Instrumen Skills Test, Instrumen
 * Wawancara, Bobot & Kelulusan, Rekapitulasi, Audit Log, Pengaturan Sistem.
 * Seluruh operasi memanggil backend API (data tetap di Neon, tanpa localStorage).
 */
import { api } from "../api.js";
import { state } from "../main.js";
import {
  esc, toast, openModal, confirmDialog, spinner, errorBox, emptyState,
  fmtDateTime, statusChip, critBadge,
} from "../ui.js";
import { fmt2 } from "../calc.js";

// ── Util: kompres gambar tanda tangan → data URL kecil (<300KB) ────────────
function fileToSignatureDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg)$/.test(file.type)) {
      reject(new Error("Gunakan berkas PNG atau JPG."));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Gagal membaca berkas."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Berkas bukan gambar yang valid."));
      img.onload = () => {
        const maxW = 520;
        const scale = Math.min(1, maxW / (img.width || maxW));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        // PNG (transparan) dulu; bila masih besar → JPG latar putih
        canvas.width = canvas.width; canvas.height = canvas.height;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        let url = canvas.toDataURL("image/png");
        if (url.length > 360000) {
          const c2 = document.createElement("canvas");
          c2.width = canvas.width; c2.height = canvas.height;
          const ctx2 = c2.getContext("2d");
          ctx2.fillStyle = "#ffffff"; ctx2.fillRect(0, 0, c2.width, c2.height);
          ctx2.drawImage(img, 0, 0, c2.width, c2.height);
          url = c2.toDataURL("image/jpeg", 0.85);
        }
        if (url.length > 380000) {
          reject(new Error("Gambar terlalu besar. Gunakan tanda tangan lebih kecil (maks ±300KB)."));
          return;
        }
        resolve(url);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function pickSignatureFile(onReady) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg";
  input.addEventListener("change", async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    try {
      onReady(await fileToSignatureDataUrl(f));
    } catch (err) {
      toast(err.message, "warn");
    }
  });
  input.click();
}

// ═══════════════════════════════════════════════════════════════════════════
// MANAJEMEN USERS
// ═══════════════════════════════════════════════════════════════════════════
export async function renderUsers(container) {
  container.innerHTML = spinner("Memuat akun pengguna…");
  let users;
  const fetchUsers = async () => {
    const data = await api.get("/api/admin/users");
    users = data.users || [];
  };
  try {
    await fetchUsers();
  } catch (err) { container.innerHTML = errorBox(err.message); return; }
  const me = state.user;

  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>Manajemen Users</h2>
        <p class="muted">Akun tim rekrutmen dan superadmin. Password disimpan sebagai hash; password sementara hanya tampil satu kali saat di-reset.</p></div>
      <button id="btn-add-user" class="btn btn-primary">+ Tambah Akun</button>
    </div>
    <div class="card"><div class="table-wrap" id="users-table"></div></div>`;

  const draw = async () => {
    const el = container.querySelector("#users-table");
    if (!el) return;
    el.innerHTML = `
      <table class="table">
        <thead><tr><th>Akun</th><th>Nama / NIP</th><th>Peran</th><th>Status</th><th>TTD</th><th></th></tr></thead>
        <tbody>
          ${users.map((u) => `
            <tr>
              <td><strong>${esc(u.username)}</strong><div class="muted small">${esc(u.email || "-")}</div></td>
              <td>${esc(u.full_name)}<div class="muted small">${esc(u.nip || "-")}</div></td>
              <td>${u.role === "superadmin"
                ? '<span class="chip chip-navy">Superadmin</span>'
                : '<span class="chip chip-teal">Tim Rekrutmen</span>'}</td>
              <td>${u.is_active ? '<span class="chip chip-teal">Aktif</span>' : '<span class="chip chip-gray">Nonaktif</span>'}
                ${u.must_change_password ? '<div class="muted small">wajib ganti password</div>' : ""}</td>
              <td>${u.has_signature ? '<span class="chip chip-blue">Ada</span>' : '<span class="muted small">-</span>'}</td>
              <td class="row-actions">
                <button class="btn btn-sm btn-ghost act-edit" data-id="${esc(u.id)}">Ubah</button>
                ${u.id !== me.id ? `
                <button class="btn btn-sm ${u.is_active ? "btn-warn" : "btn-primary"} act-toggle" data-id="${esc(u.id)}" data-active="${u.is_active ? "1" : "0"}">
                  ${u.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
                <button class="btn btn-sm btn-ghost act-reset" data-id="${esc(u.id)}" data-name="${esc(u.username)}">Reset password</button>` : '<span class="muted small">akun Anda</span>'}
                <button class="btn btn-sm btn-ghost act-sig" data-id="${esc(u.id)}" data-name="${esc(u.full_name)}" data-has="${u.has_signature ? "1" : "0"}">Tanda tangan</button>
              </td>
            </tr>`).join("")}
        </tbody>
      </table>`;

    container.querySelector("#btn-add-user").addEventListener("click", () => userModal(container, null, draw));
    el.querySelectorAll(".act-edit").forEach((b) =>
      b.addEventListener("click", () => userModal(container, users.find((u) => u.id === b.dataset.id), draw)));
    el.querySelectorAll(".act-toggle").forEach((b) =>
      b.addEventListener("click", async () => {
        const activating = b.dataset.active !== "1";
        if (!activating) {
          const ok = await confirmDialog("Nonaktifkan akun",
            "Akun nonaktif tidak dapat login dan seluruh sesinya dihapus. Lanjutkan?", "Ya, nonaktifkan");
          if (!ok) return;
        }
        try {
          await api.post(`/api/admin/users/${b.dataset.id}/set-active`, { is_active: activating });
          toast(activating ? "Akun diaktifkan." : "Akun dinonaktifkan.", "ok");
          await fetchUsers();
          draw();
        } catch (err) { toast(err.message, "warn"); }
      }));
    el.querySelectorAll(".act-reset").forEach((b) =>
      b.addEventListener("click", async () => {
        const ok = await confirmDialog("Reset password",
          `Password akun ${b.dataset.name} akan diganti dengan password sementara dan semua sesinya dihapus. Password baru hanya ditampilkan SEKALI. Lanjutkan?`,
          "Ya, reset password");
        if (!ok) return;
        try {
          const res = await api.post(`/api/admin/users/${b.dataset.id}/reset-password`, {});
          openModal({
            title: "Password sementara dibuat",
            body: `
              <p class="confirm-text">Berikan password berikut kepada <strong>${esc(b.dataset.name)}</strong>. Akun wajib menggantinya saat login pertama. Password ini <strong>tidak dapat dilihat lagi</strong> setelah dialog ditutup.</p>
              <p class="temp-pass">${esc(res.temp_password)}</p>`,
            actions: [
              { label: "Salin", className: "btn-ghost", onClick: (close) => {
                  navigator.clipboard?.writeText(res.temp_password).then(() => toast("Disalin.", "ok")).catch(() => {});
                } },
              { label: "Selesai", className: "btn-primary", onClick: (close) => close() },
            ],
          });
          await fetchUsers();
          draw();
        } catch (err) { toast(err.message, "warn"); }
      }));
    el.querySelectorAll(".act-sig").forEach((b) =>
      b.addEventListener("click", () => signatureModal(container, b.dataset.id, b.dataset.name, b.dataset.has === "1", draw)));
  };
  await draw();
}

function userModal(container, u, onSaved) {
  const isEdit = Boolean(u);
  openModal({
    title: isEdit ? `Ubah akun — ${u.username}` : "Tambah akun",
    body: `
      ${isEdit ? "" : `
      <label class="field"><span>Username *</span>
        <input id="u-username" class="input" maxlength="60" placeholder="huruf, angka, titik, garis"></label>
      <label class="field"><span>Password awal * (minimal 8 karakter)</span>
        <input id="u-password" class="input" type="text" maxlength="100" placeholder="akan diminta diganti saat login pertama"></label>`}
      <label class="field"><span>Nama lengkap *</span>
        <input id="u-fullname" class="input" maxlength="120" value="${esc(u?.full_name || "")}"></label>
      <label class="field"><span>Email</span>
        <input id="u-email" class="input" type="email" maxlength="200" value="${esc(u?.email || "")}"></label>
      <label class="field"><span>NIP</span>
        <input id="u-nip" class="input" maxlength="40" value="${esc(u?.nip || "")}"></label>
      <label class="field"><span>Peran *</span>
        <select id="u-role" class="input">
          <option value="assessor" ${u?.role === "assessor" ? "selected" : ""}>Tim Rekrutmen (Penguji)</option>
          <option value="superadmin" ${u?.role === "superadmin" ? "selected" : ""}>Superadmin</option>
        </select></label>
      <div id="u-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost" },
      {
        label: isEdit ? "Simpan perubahan" : "Buat akun", className: "btn-primary",
        onClick: async (close, overlay) => {
          const g = (id) => overlay.querySelector(id).value.trim();
          try {
            if (isEdit) {
              await api.put(`/api/admin/users/${u.id}`, {
                full_name: g("#u-fullname"), email: g("#u-email"),
                nip: g("#u-nip"), role: overlay.querySelector("#u-role").value,
              });
              toast("Perubahan akun tersimpan.", "ok");
            } else {
              await api.post("/api/admin/users", {
                username: g("#u-username"), password: overlay.querySelector("#u-password").value,
                full_name: g("#u-fullname"), email: g("#u-email"),
                nip: g("#u-nip"), role: overlay.querySelector("#u-role").value,
              });
              toast("Akun dibuat. Bagikan password awal kepada pemilik akun.", "ok");
            }
            close();
            onSaved();
          } catch (err) {
            overlay.querySelector("#u-error").innerHTML = errorBox(err.message);
          }
        },
      },
    ],
  });
}

function signatureModal(container, userId, name, hasSig, onSaved) {
  openModal({
    title: `Tanda tangan resmi — ${name}`,
    body: `
      <p class="confirm-text">Gambar tanda tangan akan dicetak pada berita acara PDF di atas nama penandatangan ini. Unggah hanya atas persetujuan pemilik tanda tangan. Format PNG (disarankan, latar transparan) atau JPG, akan diperkecil otomatis.</p>
      ${hasSig ? `<p class="muted small">Saat ini: tanda tangan sudah diunggah.</p>` : `<p class="muted small">Saat ini: belum ada tanda tangan (PDF memakai ruang tanda tangan basah).</p>`}
      <div id="sig-drop" class="settings-hint">Klik tombol di bawah untuk memilih berkas gambar.</div>
      <div id="sig-error"></div>`,
    actions: [
      { label: hasSig ? "Hapus tanda tangan" : "Tutup", className: hasSig ? "btn-warn" : "btn-ghost",
        onClick: hasSig ? async (close) => {
          const ok = await confirmDialog("Hapus tanda tangan", "Hapus gambar tanda tangan dari akun ini?", "Ya, hapus");
          if (!ok) return;
          try {
            await api.post(`/api/admin/users/${userId}/signature`, { signature_image: null });
            toast("Tanda tangan dihapus.", "ok");
            close();
            onSaved();
          } catch (err) { toast(err.message, "warn"); }
        } : (close) => close() },
      { label: "Pilih gambar…", className: "btn-primary",
        onClick: (close) => {
          pickSignatureFile(async (dataUrl) => {
            try {
              await api.post(`/api/admin/users/${userId}/signature`, { signature_image: dataUrl });
              toast("Tanda tangan tersimpan.", "ok");
              close();
              onSaved();
            } catch (err) {
              toast(err.message, "warn");
            }
          });
        } },
    ],
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// INSTRUMEN SKILLS TEST
// ═══════════════════════════════════════════════════════════════════════════
export async function renderInstrumenSkill(container) {
  container.innerHTML = spinner("Memuat instrumen…");
  let data;
  try {
    data = await api.get("/api/admin/instruments");
  } catch (err) { container.innerHTML = errorBox(err.message); return; }

  const reload = () => renderInstrumenSkill(container);
  const total = data.bobot_total;

  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>Instrumen Skills Test</h2>
        <p class="muted">Materi uji (dengan bobot) dan indikator penilaian skala 0–4. Perubahan berlaku untuk penilaian berikutnya.</p></div>
      <button id="btn-add-materi" class="btn btn-primary">+ Tambah Materi</button>
    </div>
    ${total === 100
      ? `<div class="settings-hint">Total bobot materi aktif: <strong>${total}</strong> — sesuai ketentuan 100.</div>`
      : `<div class="notice notice-red">Total bobot materi aktif saat ini <strong>${total}</strong>, bukan 100. Nilai Skills Test dihitung dari proporsi bobot, namun segera sesuaikan agar sesuai ketentuan.</div>`}
    <div id="materi-admin"></div>`;

  container.querySelector("#btn-add-materi").addEventListener("click", () =>
    materiModal(container, null, reload));

  const host = container.querySelector("#materi-admin");
  for (const m of data.skill.materi) {
    const inds = data.skill.indikator.filter((i) => i.materi_id === m.id);
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="card-head row-between">
        <h3>${esc(m.name)} ${m.is_active ? "" : '<span class="chip chip-gray">nonaktif</span>'}</h3>
        <div class="materi-meta">
          <span class="chip chip-navy">Bobot ${m.bobot}%</span>
          <span class="muted small">${inds.filter((i) => i.is_active).length} indikator aktif</span>
        </div>
      </div>
      <div class="card-body">
        ${inds.length ? inds.map((i) => `
          <div class="indikator-row">
            <div class="indikator-text">${i.is_critical ? '<span class="chip chip-red">K</span>' : ""} ${esc(i.text)}
              ${i.is_active ? "" : ' <span class="chip chip-gray">nonaktif</span>'}</div>
            <div class="row-actions">
              <button class="btn btn-sm btn-ghost act-edit-ind" data-id="${esc(i.id)}">Ubah</button>
              <button class="btn btn-sm btn-ghost act-toggle-ind" data-id="${esc(i.id)}" data-active="${i.is_active ? "1" : "0"}">${i.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
            </div>
          </div>`).join("") : `<p class="muted small">Belum ada indikator.</p>`}
        <div class="row-actions" style="margin-top:10px">
          <button class="btn btn-sm btn-secondary act-add-ind" data-materi="${esc(m.id)}" data-nama="${esc(m.name)}">+ Indikator</button>
          <button class="btn btn-sm btn-ghost act-edit-materi" data-id="${esc(m.id)}">Ubah materi</button>
          <button class="btn btn-sm ${m.is_active ? "btn-warn" : "btn-primary"} act-toggle-materi" data-id="${esc(m.id)}" data-active="${m.is_active ? "1" : "0"}">${m.is_active ? "Nonaktifkan materi" : "Aktifkan materi"}</button>
        </div>
      </div>`;
    host.appendChild(card);
  }

  host.querySelectorAll(".act-edit-materi").forEach((b) =>
    b.addEventListener("click", () => materiModal(container, data.skill.materi.find((m) => m.id === b.dataset.id), reload)));
  host.querySelectorAll(".act-toggle-materi").forEach((b) =>
    b.addEventListener("click", async () => {
      const active = b.dataset.active !== "1";
      try {
        await api.put(`/api/admin/instruments/skill-materi/${b.dataset.id}`, { is_active: active });
        toast(active ? "Materi diaktifkan." : "Materi dinonaktifkan.", "ok");
        reload();
      } catch (err) { toast(err.message, "warn"); }
    }));
  host.querySelectorAll(".act-add-ind").forEach((b) =>
    b.addEventListener("click", () => indikatorModal(container, b.dataset.materi, b.dataset.nama, null, reload)));
  host.querySelectorAll(".act-edit-ind").forEach((b) =>
    b.addEventListener("click", () => indikatorModal(container, null, null, data.skill.indikator.find((i) => i.id === b.dataset.id), reload)));
  host.querySelectorAll(".act-toggle-ind").forEach((b) =>
    b.addEventListener("click", async () => {
      const active = b.dataset.active !== "1";
      try {
        await api.put(`/api/admin/instruments/skill-indikator/${b.dataset.id}`, { is_active: active });
        toast(active ? "Indikator diaktifkan." : "Indikator dinonaktifkan.", "ok");
        reload();
      } catch (err) { toast(err.message, "warn"); }
    }));
}

function materiModal(container, m, onSaved) {
  const isEdit = Boolean(m);
  openModal({
    title: isEdit ? `Ubah materi — ${m.name}` : "Tambah materi uji",
    body: `
      <label class="field"><span>Nama materi *</span>
        <input id="m-name" class="input" maxlength="150" value="${esc(m?.name || "")}"></label>
      <label class="field"><span>Bobot (persen, 0–100) *</span>
        <input id="m-bobot" class="input" type="number" min="0" max="100" step="1" value="${m?.bobot ?? 20}"></label>
      <label class="field"><span>Posisi urutan (0–999)</span>
        <input id="m-pos" class="input" type="number" min="0" max="999" step="1" value="${m?.position ?? 99}"></label>
      <div id="m-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost" },
      {
        label: "Simpan", className: "btn-primary",
        onClick: async (close, overlay) => {
          const body = {
            name: overlay.querySelector("#m-name").value.trim(),
            bobot: Number(overlay.querySelector("#m-bobot").value),
            position: Number(overlay.querySelector("#m-pos").value),
          };
          try {
            if (isEdit) await api.put(`/api/admin/instruments/skill-materi/${m.id}`, body);
            else await api.post("/api/admin/instruments/skill-materi", body);
            toast("Materi tersimpan.", "ok");
            close();
            onSaved();
          } catch (err) {
            overlay.querySelector("#m-error").innerHTML = errorBox(err.message);
          }
        },
      },
    ],
  });
}

function indikatorModal(container, materiId, materiNama, ind, onSaved) {
  const isEdit = Boolean(ind);
  openModal({
    title: isEdit ? "Ubah indikator" : `Tambah indikator — ${materiNama}`,
    body: `
      <label class="field"><span>Teks indikator *</span>
        <textarea id="i-text" class="input" rows="3" maxlength="400">${esc(ind?.text || "")}</textarea></label>
      <label class="field-row"><input id="i-critical" type="checkbox" ${ind?.is_critical ? "checked" : ""}>
        <span>Indikator <strong>kritis keselamatan pasien</strong> (K) — ditandai khusus pada formulir penilaian.</span></label>
      <label class="field"><span>Posisi urutan (0–999)</span>
        <input id="i-pos" class="input" type="number" min="0" max="999" step="1" value="${ind?.position ?? 99}"></label>
      <div id="i-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost" },
      {
        label: "Simpan", className: "btn-primary",
        onClick: async (close, overlay) => {
          const body = {
            text: overlay.querySelector("#i-text").value.trim(),
            is_critical: overlay.querySelector("#i-critical").checked,
            position: Number(overlay.querySelector("#i-pos").value),
          };
          try {
            if (isEdit) await api.put(`/api/admin/instruments/skill-indikator/${ind.id}`, body);
            else await api.post("/api/admin/instruments/skill-indikator", { ...body, materi_id: materiId });
            toast("Indikator tersimpan.", "ok");
            close();
            onSaved();
          } catch (err) {
            overlay.querySelector("#i-error").innerHTML = errorBox(err.message);
          }
        },
      },
    ],
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// INSTRUMEN WAWANCARA
// ═══════════════════════════════════════════════════════════════════════════
export async function renderInstrumenWawancara(container) {
  container.innerHTML = spinner("Memuat instrumen…");
  let data;
  try {
    data = await api.get("/api/admin/instruments");
  } catch (err) { container.innerHTML = errorBox(err.message); return; }
  const reload = () => renderInstrumenWawancara(container);
  const komponen = data.wawancara;

  container.innerHTML = `
    <div class="page-head row-between wrap">
      <div><h2>Instrumen Wawancara</h2>
        <p class="muted">Komponen penilaian wawancara skala 1–5. Nilai wawancara = total skor ÷ skor maksimal × 100.</p></div>
      <button id="btn-add-komp" class="btn btn-primary">+ Tambah Komponen</button>
    </div>
    <div class="card">
      <div class="card-body">
        ${komponen.length ? komponen.map((k, i) => `
          <div class="indikator-row">
            <div class="indikator-text"><strong>${i + 1}.</strong> ${esc(k.text)}
              ${k.is_active ? "" : ' <span class="chip chip-gray">nonaktif</span>'}</div>
            <div class="row-actions">
              <button class="btn btn-sm btn-ghost act-edit" data-id="${esc(k.id)}">Ubah</button>
              <button class="btn btn-sm btn-ghost act-toggle" data-id="${esc(k.id)}" data-active="${k.is_active ? "1" : "0"}">${k.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
            </div>
          </div>`).join("") : emptyState("Belum ada komponen wawancara.")}
      </div>
    </div>`;

  container.querySelector("#btn-add-komp").addEventListener("click", () => komponenModal(container, null, reload));
  container.querySelectorAll(".act-edit").forEach((b) =>
    b.addEventListener("click", () => komponenModal(container, komponen.find((k) => k.id === b.dataset.id), reload)));
  container.querySelectorAll(".act-toggle").forEach((b) =>
    b.addEventListener("click", async () => {
      const active = b.dataset.active !== "1";
      try {
        await api.put(`/api/admin/instruments/wawancara/${b.dataset.id}`, { is_active: active });
        toast(active ? "Komponen diaktifkan." : "Komponen dinonaktifkan.", "ok");
        reload();
      } catch (err) { toast(err.message, "warn"); }
    }));
}

function komponenModal(container, k, onSaved) {
  const isEdit = Boolean(k);
  openModal({
    title: isEdit ? "Ubah komponen wawancara" : "Tambah komponen wawancara",
    body: `
      <label class="field"><span>Teks komponen *</span>
        <textarea id="k-text" class="input" rows="3" maxlength="300">${esc(k?.text || "")}</textarea></label>
      <label class="field"><span>Posisi urutan (0–999)</span>
        <input id="k-pos" class="input" type="number" min="0" max="999" step="1" value="${k?.position ?? 99}"></label>
      <div id="k-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost" },
      {
        label: "Simpan", className: "btn-primary",
        onClick: async (close, overlay) => {
          const body = {
            text: overlay.querySelector("#k-text").value.trim(),
            position: Number(overlay.querySelector("#k-pos").value),
          };
          try {
            if (isEdit) await api.put(`/api/admin/instruments/wawancara/${k.id}`, body);
            else await api.post("/api/admin/instruments/wawancara", body);
            toast("Komponen tersimpan.", "ok");
            close();
            onSaved();
          } catch (err) {
            overlay.querySelector("#k-error").innerHTML = errorBox(err.message);
          }
        },
      },
    ],
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// BOBOT & KELULUSAN
// ═══════════════════════════════════════════════════════════════════════════
export async function renderBobot(container) {
  container.innerHTML = spinner("Memuat pengaturan…");
  let settings;
  try {
    settings = (await api.get("/api/admin/settings")).settings;
  } catch (err) { container.innerHTML = errorBox(err.message); return; }

  const kategori = Array.isArray(settings.kategori) && settings.kategori.length
    ? settings.kategori.map((c) => ({ label: c.label, min: c.min }))
    : [
        { label: "Sangat Baik", min: 85 },
        { label: "Baik", min: 75 },
        { label: "Cukup", min: 65 },
        { label: "Kurang", min: 0 },
      ];
  const rules = settings.rekomendasi_rules || {};

  container.innerHTML = `
    <div class="page-head"><h2>Bobot &amp; Standar Kelulusan</h2>
      <p class="muted">Formula nilai akhir, jumlah penguji wajib, kategori hasil, dan aturan rekomendasi. Berlaku untuk seluruh penilaian.</p></div>

    <div class="card">
      <div class="card-head"><h3>Formula Nilai Akhir</h3></div>
      <div class="card-body">
        <p class="settings-hint" id="na-preview">NA = Skills × <b data-k="bs"></b>% + Wawancara × <b data-k="bw"></b>% — total bobot wajib 100.</p>
        <div class="inline-form">
          <label class="field" style="flex:1 1 150px"><span>Bobot Skills Test (%)</span>
            <input id="b-skills" class="input" type="number" min="0" max="100" step="1" value="${settings.bobot_skills ?? 70}"></label>
          <label class="field" style="flex:1 1 150px"><span>Bobot Wawancara (%)</span>
            <input id="b-wawancara" class="input" type="number" min="0" max="100" step="1" value="${settings.bobot_wawancara ?? 30}"></label>
        </div>
        <label class="field" style="max-width:280px"><span>Penguji wajib per peserta (1–10)</span>
          <input id="b-required" class="input" type="number" min="1" max="10" step="1" value="${settings.required_assessors ?? 2}"></label>
        <div id="b-sum-info" class="muted small"></div>
      </div>
    </div>

    <div class="card">
      <div class="card-head row-between"><h3>Kategori Hasil</h3>
        <button id="btn-add-kategori" class="btn btn-sm btn-ghost">+ Baris kategori</button></div>
      <div class="card-body">
        <p class="muted small">Urutkan dari ambang tertinggi ke terendah. Kategori dipilih dari nilai akhir tertinggi yang terlewati.</p>
        <div id="kategori-rows"></div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Aturan Rekomendasi</h3></div>
      <div class="card-body">
        <div class="inline-form">
          <label class="field" style="flex:1 1 180px"><span>Minimal NA “Direkomendasikan”</span>
            <input id="r-sangat" class="input" type="number" min="0" max="100" step="1" value="${rules.sangat_baik_min ?? 85}"></label>
          <label class="field" style="flex:1 1 180px"><span>Minimal NA “Dengan pertimbangan”</span>
            <input id="r-pertim" class="input" type="number" min="0" max="100" step="1" value="${rules.pertimbangan_min ?? 65}"></label>
        </div>
        <label class="field"><span>Kebijakan critical fail</span>
          <select id="r-policy" class="input">
            <option value="force_not_recommended" ${rules.critical_fail_policy !== "record_only" ? "selected" : ""}>Memaksa rekomendasi “Tidak direkomendasikan”</option>
            <option value="record_only" ${rules.critical_fail_policy === "record_only" ? "selected" : ""}>Hanya dicatat, tidak mengubah rekomendasi</option>
          </select></label>
      </div>
    </div>

    <div class="save-bar">
      <span class="muted small">Perubahan tersimpan di database melalui backend.</span>
      <button id="btn-save-bobot" class="btn btn-primary">Simpan pengaturan</button>
    </div>`;

  const kategoriHost = container.querySelector("#kategori-rows");
  const drawKategori = () => {
    kategoriHost.innerHTML = kategori.map((c, i) => `
      <div class="indikator-row" data-ki="${i}">
        <div class="inline-form" style="flex:1">
          <label class="field" style="flex:2 1 200px;margin:0"><span>Label kategori ${i + 1}</span>
            <input class="input kat-label" maxlength="60" value="${esc(c.label)}"></label>
          <label class="field" style="flex:1 1 110px;margin:0"><span>Minimal NA</span>
            <input class="input kat-min" type="number" min="0" max="100" step="1" value="${c.min}"></label>
        </div>
        <button class="btn btn-sm btn-ghost kat-del" ${kategori.length <= 1 ? "disabled" : ""}>Hapus</button>
      </div>`).join("");
    kategoriHost.querySelectorAll(".kat-del").forEach((b, idx) =>
      b.addEventListener("click", () => { kategori.splice(idx, 1); drawKategori(); }));
  };
  drawKategori();
  container.querySelector("#btn-add-kategori").addEventListener("click", () => {
    const lastMin = kategori.length ? kategori[kategori.length - 1].min : 0;
    kategori.push({ label: "", min: Math.max(0, lastMin - 10) });
    drawKategori();
  });

  const sumInfo = container.querySelector("#b-sum-info");
  const preview = container.querySelector("#na-preview");
  const updateSum = () => {
    const s = Number(container.querySelector("#b-skills").value || 0);
    const w = Number(container.querySelector("#b-wawancara").value || 0);
    preview.querySelectorAll('[data-k="bs"]').forEach((el) => (el.textContent = String(s)));
    preview.querySelectorAll('[data-k="bw"]').forEach((el) => (el.textContent = String(w)));
    sumInfo.innerHTML = s + w === 100
      ? '<span class="save-ok">Total bobot: 100 ✓</span>'
      : `<span style="color:var(--red-600)">Total bobot: ${s + w} — wajib tepat 100 sebelum disimpan.</span>`;
  };
  container.querySelector("#b-skills").addEventListener("input", updateSum);
  container.querySelector("#b-wawancara").addEventListener("input", updateSum);
  updateSum();

  container.querySelector("#btn-save-bobot").addEventListener("click", async () => {
    const body = {
      bobot_skills: Number(container.querySelector("#b-skills").value),
      bobot_wawancara: Number(container.querySelector("#b-wawancara").value),
      required_assessors: Number(container.querySelector("#b-required").value),
      rekomendasi_rules: {
        sangat_baik_min: Number(container.querySelector("#r-sangat").value),
        pertimbangan_min: Number(container.querySelector("#r-pertim").value),
        critical_fail_policy: container.querySelector("#r-policy").value,
      },
      kategori: kategori.map((c, i) => ({
        label: (kategoriHost.querySelectorAll(".kat-label")[i]?.value || "").trim(),
        min: Number(kategoriHost.querySelectorAll(".kat-min")[i]?.value || 0),
      })),
    };
    try {
      const res = await api.put("/api/admin/settings", body);
      settings = res.settings;
      toast("Pengaturan bobot & kelulusan tersimpan.", "ok");
    } catch (err) {
      toast(err.message, "warn");
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// REKAPITULASI
// ═══════════════════════════════════════════════════════════════════════════
export async function renderRecap(container) {
  container.innerHTML = spinner("Menghitung rekapitulasi…");
  let data;
  try {
    data = await api.get("/api/admin/recap");
  } catch (err) { container.innerHTML = errorBox(err.message); return; }
  const { summary, detail } = data;

  container.innerHTML = `
    <div class="page-head"><h2>Rekapitulasi</h2>
      <p class="muted">Ringkasan per profesi/formasi dan detail seluruh peserta aktif. Sumber data dihitung langsung dari database.</p></div>

    <div class="card">
      <div class="card-head"><h3>Ringkasan per profesi/formasi</h3></div>
      <div class="table-wrap">
        ${summary.length ? `
        <table class="table">
          <thead><tr><th>Profesi</th><th>Formasi</th><th>Total</th><th>Dinilai</th><th>Terkunci</th><th>Rata-rata NA</th></tr></thead>
          <tbody>${summary.map((g) => `
            <tr>
              <td>${esc(g.profesi)}</td><td>${esc(g.formasi)}</td>
              <td class="num">${g.total}</td><td class="num">${g.dinilai}</td><td class="num">${g.locked}</td>
              <td class="num"><strong>${g.rata_na === null || g.rata_na === undefined ? "-" : fmt2(g.rata_na)}</strong></td>
            </tr>`).join("")}</tbody>
        </table>` : emptyState("Belum ada peserta aktif.")}
      </div>
    </div>

    <div class="card">
      <div class="card-head row-between wrap"><h3>Detail peserta</h3>
        <input id="recap-search" class="input" type="search" style="max-width:280px" placeholder="Cari peserta…"></div>
      <div class="table-wrap" id="recap-detail"></div>
    </div>`;

  const drawDetail = () => {
    const q = (container.querySelector("#recap-search")?.value || "").toLowerCase().trim();
    let rows = detail || [];
    if (q) rows = rows.filter((r) =>
      [r.full_name, r.reg_no, r.profesi, r.formasi].some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#recap-detail");
    if (!rows.length) { el.innerHTML = emptyState("Tidak ada data."); return; }
    el.innerHTML = `
      <table class="table">
        <thead><tr><th>Peserta</th><th>No. Registrasi</th><th>Status</th><th>Skills</th><th>Wawancara</th>
          <th>Nilai Akhir</th><th>Kategori</th><th>Rekomendasi</th><th></th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr>
            <td><strong>${esc(r.full_name)}</strong>${critBadge(r.criticalFail)}
              <div class="muted small">${esc(r.assessors?.join(", ") || "-")}</div></td>
            <td>${esc(r.reg_no)}</td>
            <td>${statusChip(r.status)}<div class="muted small">${r.completedCount}/${r.requiredAssessors}</div></td>
            <td class="num">${fmt2(r.skills)}</td>
            <td class="num">${fmt2(r.wawancara)}</td>
            <td class="num"><strong>${fmt2(r.na)}</strong></td>
            <td>${esc(r.category || "-")}</td>
            <td class="small">${esc(r.recommendation || "-")}</td>
            <td><a class="btn btn-sm btn-ghost" href="#/hasil/${esc(r.id)}">Detail</a></td>
          </tr>`).join("")}</tbody>
      </table>`;
  };
  drawDetail();
  container.querySelector("#recap-search").addEventListener("input", drawDetail);
}

// ═══════════════════════════════════════════════════════════════════════════
// AUDIT LOG
// ═══════════════════════════════════════════════════════════════════════════
export async function renderAudit(container) {
  container.innerHTML = spinner("Memuat audit log…");
  let data;
  try {
    data = await api.get("/api/admin/audit?limit=200");
  } catch (err) { container.innerHTML = errorBox(err.message); return; }
  let rows = data.audit || [];

  container.innerHTML = `
    <div class="page-head"><h2>Audit Log</h2>
      <p class="muted">Jejak seluruh tindakan penting: perubahan skor (nilai lama → baru), kunci/buka hasil, perubahan konfigurasi, dan aktivitas akun.</p></div>
    <div class="card">
      <div class="card-body inline-form">
        <label class="field" style="flex:1 1 180px;margin:0"><span>Filter aksi</span>
          <select id="audit-action" class="input">
            <option value="">Semua aksi</option>
            ${[...new Set(rows.map((r) => r.action))].sort().map((a) =>
              `<option value="${esc(a)}">${esc(a)}</option>`).join("")}
          </select></label>
        <label class="field" style="flex:1 1 180px;margin:0"><span>Cari aktor / objek</span>
          <input id="audit-q" class="input" type="search" placeholder="nama pengguna…"></label>
      </div>
      <div class="table-wrap" id="audit-table"></div>
    </div>`;

  const draw = () => {
    const action = container.querySelector("#audit-action").value;
    const q = container.querySelector("#audit-q").value.toLowerCase().trim();
    let list = rows;
    if (action) list = list.filter((r) => r.action === action);
    if (q) list = list.filter((r) =>
      [r.actor_name, r.entity, r.entity_id].some((v) => String(v || "").toLowerCase().includes(q)));
    const el = container.querySelector("#audit-table");
    if (!list.length) { el.innerHTML = emptyState("Tidak ada catatan audit yang cocok."); return; }
    el.innerHTML = `
      <table class="table">
        <thead><tr><th>Waktu</th><th>Aktor</th><th>Aksi</th><th>Objek</th><th>Detail</th></tr></thead>
        <tbody>${list.map((r) => `
          <tr>
            <td class="small" style="white-space:nowrap">${esc(fmtDateTime(r.created_at))}</td>
            <td>${esc(r.actor_name || "-")}</td>
            <td><span class="chip chip-navy audit-action">${esc(r.action)}</span></td>
            <td class="small muted">${esc(r.entity || "-")}${r.entity_id ? `<div>${esc(String(r.entity_id).slice(0, 8))}…</div>` : ""}</td>
            <td>${r.details ? `
              <details class="audit-details">
                <summary>Lihat detail</summary>
                <pre>${esc(JSON.stringify(safeParse(r.details), null, 1))}</pre>
              </details>` : '<span class="muted small">-</span>'}</td>
          </tr>`).join("")}</tbody>
      </table>`;
  };
  const safeParse = (s) => { try { return typeof s === "string" ? JSON.parse(s) : s; } catch { return s; } };
  draw();
  container.querySelector("#audit-action").addEventListener("change", draw);
  container.querySelector("#audit-q").addEventListener("input", draw);
}

// ═══════════════════════════════════════════════════════════════════════════
// PENGATURAN SISTEM (identitas instansi, formasi, penandatangan, keamanan sesi)
// ═══════════════════════════════════════════════════════════════════════════
export async function renderSistem(container) {
  container.innerHTML = spinner("Memuat pengaturan sistem…");
  let settings, formasi, signatories;
  try {
    [settings, formasi, signatories] = await Promise.all([
      api.get("/api/admin/settings").then((r) => r.settings),
      api.get("/api/admin/formasi").then((r) => r.formasi),
      api.get("/api/admin/signatories").then((r) => r.signatories),
    ]);
  } catch (err) { container.innerHTML = errorBox(err.message); return; }

  container.innerHTML = `
    <div class="page-head"><h2>Pengaturan Sistem</h2>
      <p class="muted">Identitas instansi (kop PDF), kegiatan seleksi, formasi, penandatangan berita acara, dan keamanan sesi.</p></div>

    <div class="card">
      <div class="card-head"><h3>Identitas Instansi &amp; Kegiatan</h3></div>
      <div class="card-body">
        <label class="field"><span>Baris 1 kop (mis. PEMERINTAH KABUPATEN KUTAI KARTANEGARA)</span>
          <input id="s-baris1" class="input" maxlength="150" value="${esc(settings.instansi_baris1 || "")}"></label>
        <label class="field"><span>Baris 2 kop (mis. DINAS KESEHATAN)</span>
          <input id="s-baris2" class="input" maxlength="150" value="${esc(settings.instansi_baris2 || "")}"></label>
        <label class="field"><span>Alamat instansi (opsional, muncul di kop PDF)</span>
          <input id="s-alamat" class="input" maxlength="250" value="${esc(settings.instansi_alamat || "")}"></label>
        <label class="field"><span>Nama kegiatan seleksi</span>
          <input id="s-kegiatan" class="input" maxlength="150" value="${esc(settings.kegiatan_nama || "")}"></label>
        <label class="field" style="max-width:280px"><span>Masa aktif sesi login (jam, 1–72)</span>
          <input id="s-sesi" class="input" type="number" min="1" max="72" step="1" value="${settings.sesi_kedaluwarsa_jam ?? 12}"></label>
        <div id="s-error"></div>
        <button id="btn-save-sistem" class="btn btn-primary">Simpan identitas</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head row-between"><h3>Formasi / Profesi yang Dinilai</h3>
        <button id="btn-add-formasi" class="btn btn-sm btn-primary">+ Formasi</button></div>
      <div class="table-wrap" id="formasi-table"></div>
    </div>

    <div class="card">
      <div class="card-head row-between"><h3>Penandatangan Berita Acara</h3>
        <button id="btn-add-sign" class="btn btn-sm btn-primary">+ Penandatangan</button></div>
      <div class="card-body">
        <p class="muted small">Nama, jabatan, dan tanda tangan resmi (opsional) yang dicetak pada bagian pengesahan PDF, di bawah tanda tangan penguji.</p>
      </div>
      <div class="table-wrap" id="sign-table"></div>
    </div>`;

  // ── Identitas ──
  container.querySelector("#btn-save-sistem").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api.put("/api/admin/settings", {
        instansi_baris1: container.querySelector("#s-baris1").value.trim(),
        instansi_baris2: container.querySelector("#s-baris2").value.trim(),
        instansi_alamat: container.querySelector("#s-alamat").value.trim(),
        kegiatan_nama: container.querySelector("#s-kegiatan").value.trim(),
        sesi_kedaluwarsa_jam: Number(container.querySelector("#s-sesi").value),
      });
      toast("Identitas sistem tersimpan.", "ok");
    } catch (err) {
      container.querySelector("#s-error").innerHTML = errorBox(err.message);
    }
    btn.disabled = false;
  });

  // ── Formasi ──
  const drawFormasi = () => {
    const el = container.querySelector("#formasi-table");
    el.innerHTML = formasi.length ? `
      <table class="table">
        <thead><tr><th>Formasi</th><th>Profesi</th><th>Status</th><th></th></tr></thead>
        <tbody>${formasi.map((f) => `
          <tr>
            <td>${esc(f.name)}</td><td>${esc(f.profesi)}</td>
            <td>${f.is_active ? '<span class="chip chip-teal">Aktif</span>' : '<span class="chip chip-gray">Nonaktif</span>'}</td>
            <td class="row-actions">
              <button class="btn btn-sm btn-ghost f-edit" data-id="${esc(f.id)}">Ubah</button>
              <button class="btn btn-sm btn-ghost f-toggle" data-id="${esc(f.id)}" data-active="${f.is_active ? "1" : "0"}">${f.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
            </td>
          </tr>`).join("")}</tbody>
      </table>` : emptyState("Belum ada formasi. Contoh: Perawat PSC 119 — profesi Perawat.");
    el.querySelectorAll(".f-edit").forEach((b) =>
      b.addEventListener("click", () => formasiModal(container, formasi.find((f) => f.id === b.dataset.id), renderSistem)));
    el.querySelectorAll(".f-toggle").forEach((b) =>
      b.addEventListener("click", async () => {
        try {
          await api.put(`/api/admin/formasi/${b.dataset.id}`, { is_active: b.dataset.active !== "1" });
          toast("Status formasi diubah.", "ok");
          renderSistem(container);
        } catch (err) { toast(err.message, "warn"); }
      }));
  };
  drawFormasi();
  container.querySelector("#btn-add-formasi").addEventListener("click", () => formasiModal(container, null, renderSistem));

  // ── Penandatangan ──
  const drawSign = () => {
    const el = container.querySelector("#sign-table");
    el.innerHTML = signatories.length ? `
      <table class="table">
        <thead><tr><th>Nama / NIP</th><th>Jabatan</th><th>Label</th><th>Urut</th><th>TTD</th><th>Status</th><th></th></tr></thead>
        <tbody>${signatories.map((s) => `
          <tr>
            <td><strong>${esc(s.name)}</strong><div class="muted small">${esc(s.nip || "-")}</div></td>
            <td>${esc(s.jabatan)}</td>
            <td class="small">${esc(s.role_label || "Mengetahui")}</td>
            <td class="num">${s.position}</td>
            <td>${s.has_signature ? '<span class="chip chip-blue">Ada</span>' : '<span class="muted small">basah</span>'}</td>
            <td>${s.is_active ? '<span class="chip chip-teal">Aktif</span>' : '<span class="chip chip-gray">Nonaktif</span>'}</td>
            <td class="row-actions">
              <button class="btn btn-sm btn-ghost s-edit" data-id="${esc(s.id)}">Ubah</button>
              <button class="btn btn-sm btn-ghost s-toggle" data-id="${esc(s.id)}" data-active="${s.is_active ? "1" : "0"}">${s.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
            </td>
          </tr>`).join("")}</tbody>
      </table>` : emptyState("Belum ada penandatangan tambahan. Penguji tetap tercetak dari akun penilai.");
    el.querySelectorAll(".s-edit").forEach((b) =>
      b.addEventListener("click", () => signatoryModal(container, signatories.find((s) => s.id === b.dataset.id), renderSistem)));
    el.querySelectorAll(".s-toggle").forEach((b) =>
      b.addEventListener("click", async () => {
        try {
          await api.put(`/api/admin/signatories/${b.dataset.id}`, { is_active: b.dataset.active !== "1" });
          toast("Status penandatangan diubah.", "ok");
          renderSistem(container);
        } catch (err) { toast(err.message, "warn"); }
      }));
  };
  drawSign();
  container.querySelector("#btn-add-sign").addEventListener("click", () => signatoryModal(container, null, renderSistem));
}

function formasiModal(container, f, onSaved) {
  const isEdit = Boolean(f);
  openModal({
    title: isEdit ? `Ubah formasi — ${f.name}` : "Tambah formasi",
    body: `
      <label class="field"><span>Nama formasi *</span>
        <input id="f-name" class="input" maxlength="120" value="${esc(f?.name || "")}" placeholder="mis. Perawat PSC 119"></label>
      <label class="field"><span>Profesi *</span>
        <input id="f-profesi" class="input" maxlength="120" value="${esc(f?.profesi || "")}" placeholder="mis. Perawat"></label>
      <div id="f-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost" },
      {
        label: "Simpan", className: "btn-primary",
        onClick: async (close, overlay) => {
          const body = {
            name: overlay.querySelector("#f-name").value.trim(),
            profesi: overlay.querySelector("#f-profesi").value.trim(),
          };
          try {
            if (isEdit) await api.put(`/api/admin/formasi/${f.id}`, body);
            else await api.post("/api/admin/formasi", body);
            toast("Formasi tersimpan.", "ok");
            close();
            onSaved(container);
          } catch (err) {
            overlay.querySelector("#f-error").innerHTML = errorBox(err.message);
          }
        },
      },
    ],
  });
}

function signatoryModal(container, s, onSaved) {
  const isEdit = Boolean(s);
  let pendingSignature;
  openModal({
    title: isEdit ? `Ubah penandatangan — ${s.name}` : "Tambah penandatangan",
    body: `
      <label class="field"><span>Nama lengkap *</span>
        <input id="g-name" class="input" maxlength="120" value="${esc(s?.name || "")}"></label>
      <label class="field"><span>Jabatan *</span>
        <input id="g-jabatan" class="input" maxlength="120" value="${esc(s?.jabatan || "")}" placeholder="mis. Kepala Dinas Kesehatan"></label>
      <label class="field"><span>NIP</span>
        <input id="g-nip" class="input" maxlength="40" value="${esc(s?.nip || "")}"></label>
      <label class="field"><span>Label peran di PDF</span>
        <input id="g-label" class="input" maxlength="60" value="${esc(s?.role_label || "Mengetahui")}" placeholder="mis. Mengetahui / Menyetujui"></label>
      <label class="field"><span>Urutan cetak (0–99)</span>
        <input id="g-pos" class="input" type="number" min="0" max="99" step="1" value="${s?.position ?? 0}"></label>
      ${s?.has_signature ? `<p class="muted small">Tanda tangan sudah ada — pilih gambar baru untuk mengganti.</p>` : ""}
      <label class="field"><span>Gambar tanda tangan (opsional, PNG/JPG)</span>
        <div class="row-actions"><button id="g-pick" class="btn btn-sm btn-ghost" type="button">Pilih gambar…</button>
        <span id="g-picked" class="muted small">${s?.has_signature ? "sudah ada" : "belum ada"}</span></div></label>
      <div id="g-error"></div>`,
    actions: [
      { label: "Batal", className: "btn-ghost" },
      {
        label: "Simpan", className: "btn-primary",
        onClick: async (close, overlay) => {
          const body = {
            name: overlay.querySelector("#g-name").value.trim(),
            jabatan: overlay.querySelector("#g-jabatan").value.trim(),
            nip: overlay.querySelector("#g-nip").value.trim(),
            role_label: overlay.querySelector("#g-label").value.trim(),
            position: Number(overlay.querySelector("#g-pos").value),
          };
          if (pendingSignature !== undefined) body.signature_image = pendingSignature;
          try {
            if (isEdit) await api.put(`/api/admin/signatories/${s.id}`, body);
            else await api.post("/api/admin/signatories", body);
            toast("Penandatangan tersimpan.", "ok");
            close();
            onSaved(container);
          } catch (err) {
            overlay.querySelector("#g-error").innerHTML = errorBox(err.message);
          }
        },
      },
    ],
  });
  const overlay = document.querySelector("#modal-root .modal:last-of-type");
  if (!overlay) return;
  overlay.querySelector("#g-pick").addEventListener("click", () => {
    pickSignatureFile((dataUrl) => {
      pendingSignature = dataUrl;
      const note = overlay.querySelector("#g-picked");
      if (note) note.textContent = "gambar siap — akan diunggah saat disimpan";
    });
  });
}
