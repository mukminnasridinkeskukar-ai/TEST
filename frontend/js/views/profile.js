/** TEST - View profil akun: info diri + ganti password. */
import { api, ApiError } from "../api.js";
import { esc, toast, errorBox } from "../ui.js";
import { state, setUser } from "../main.js";

export function renderProfile(container) {
  const u = state.user || {};
  container.innerHTML = `
    <div class="page-head"><h2>Profil Akun</h2>
      <p class="muted">Identitas Anda tercatat otomatis sebagai penilai pada setiap skor dan berita acara PDF.</p></div>
    <div class="card">
      <div class="card-head"><h3>Informasi akun</h3></div>
      <div class="card-body">
        <table class="table kv">
          <tbody>
            <tr><th>Nama lengkap</th><td>${esc(u.full_name)}</td></tr>
            <tr><th>Username</th><td>${esc(u.username)}</td></tr>
            <tr><th>Email</th><td>${esc(u.email || "-")}</td></tr>
            <tr><th>NIP</th><td>${esc(u.nip || "-")}</td></tr>
            <tr><th>Peran</th><td>${u.role === "superadmin" ? "Superadmin" : "Tim Rekrutmen (Penguji)"}</td></tr>
            <tr><th>Tanda tangan resmi</th><td>${u.has_signature ? "Telah diunggah oleh superadmin" : "Belum ada (PDF memakai ruang tanda tangan basah)"}</td></tr>
          </tbody>
        </table>
        <p class="muted small">Perubahan data profil dan unggah tanda tangan hanya dapat dilakukan superadmin melalui menu Manajemen Users.</p>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><h3>Ganti password</h3></div>
      <div class="card-body">
        <form id="pw-form">
          <label class="field"><span>Password lama</span>
            <input name="old_password" type="password" required></label>
          <label class="field"><span>Password baru (minimal 8 karakter)</span>
            <input name="new_password" type="password" required minlength="8" maxlength="100"></label>
          <label class="field"><span>Ulangi password baru</span>
            <input name="new_password2" type="password" required minlength="8"></label>
          <div id="pw-error"></div>
          <button class="btn btn-primary" type="submit">Ganti password</button>
        </form>
      </div>
    </div>`;

  const form = container.querySelector("#pw-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const errEl = container.querySelector("#pw-error");
    errEl.innerHTML = "";
    if (String(fd.get("new_password")) !== String(fd.get("new_password2"))) {
      errEl.innerHTML = errorBox("Ulangi password baru tidak sama.");
      return;
    }
    try {
      await api.post("/api/auth/change-password", {
        old_password: String(fd.get("old_password")),
        new_password: String(fd.get("new_password")),
      });
      toast("Password diganti. Silakan login kembali.", "ok");
      state.user = null;
      location.hash = "#/login";
    } catch (err) {
      errEl.innerHTML = errorBox(err instanceof ApiError ? err.message : "Gagal mengganti password.");
    }
  });
  void setUser;
}
