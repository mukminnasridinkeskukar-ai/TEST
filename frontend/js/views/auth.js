/** TEST - View: login & wajib ganti password. */
import { api, ApiError } from "../api.js";
import { esc, toast, errorBox } from "../ui.js";
import { setUser, state, render } from "../main.js";

export function renderLogin(container) {
  const cfg = state.publicConfig || {};
  container.innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <div class="login-brand">
          <div class="brand-logo big" aria-hidden="true"></div>
          <h1>TEST</h1>
          <p class="login-sub">Terpadu Evaluasi Seleksi Tenaga</p>
          <p class="login-instansi">${esc(cfg.instansi_baris1 || "")}<br>${esc(cfg.instansi_baris2 || "")}</p>
        </div>
        <form id="login-form" autocomplete="off">
          <label class="field">
            <span>Username atau email</span>
            <input name="login" type="text" required maxlength="120" placeholder="mis. penguji1">
          </label>
          <label class="field">
            <span>Password</span>
            <input name="password" type="password" required maxlength="100" placeholder="••••••••">
          </label>
          <div id="login-error"></div>
          <button class="btn btn-primary btn-block" type="submit">Masuk</button>
        </form>
        <p class="login-foot">Penilaian uji keterampilan & wawancara seleksi tenaga kesehatan.<br>
        Akses hanya untuk tim rekrutmen resmi.</p>
      </div>
    </div>`;

  const form = container.querySelector("#login-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = container.querySelector("#login-error");
    errBox.innerHTML = "";
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    btn.textContent = "Memproses…";
    try {
      const fd = new FormData(form);
      const res = await api.post("/api/auth/login", {
        login: String(fd.get("login") || "").trim(),
        password: String(fd.get("password") || ""),
      });
      setUser(res.user);
      location.hash = res.user.must_change_password ? "#/profil" : "#/dashboard";
      render();
    } catch (err) {
      errBox.innerHTML = errorBox(err instanceof ApiError ? err.message : "Gagal masuk. Coba lagi.");
      btn.disabled = false;
      btn.textContent = "Masuk";
    }
  });
}

export function renderForceChange(container) {
  container.innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <div class="login-brand">
          <h1 class="h-teal">Ganti Password</h1>
          <p class="login-sub">Untuk keamanan, ganti password sementara Anda sebelum melanjutkan.</p>
        </div>
        <form id="fc-form">
          <label class="field"><span>Password lama / sementara</span>
            <input name="old_password" type="password" required></label>
          <label class="field"><span>Password baru (minimal 8 karakter)</span>
            <input name="new_password" type="password" required minlength="8" maxlength="100"></label>
          <label class="field"><span>Ulangi password baru</span>
            <input name="new_password2" type="password" required minlength="8"></label>
          <div id="fc-error"></div>
          <button class="btn btn-primary btn-block" type="submit">Simpan password baru</button>
        </form>
      </div>
    </div>`;
  const form = container.querySelector("#fc-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const errBox = container.querySelector("#fc-error");
    errBox.innerHTML = "";
    if (String(fd.get("new_password")) !== String(fd.get("new_password2"))) {
      errBox.innerHTML = errorBox("Ulangi password baru tidak sama.");
      return;
    }
    try {
      await api.post("/api/auth/change-password", {
        old_password: String(fd.get("old_password")),
        new_password: String(fd.get("new_password")),
      });
      const me = await api.get("/api/auth/me", { noRedirect: true });
      setUser(me.user);
      toast("Password berhasil diganti.", "ok");
      location.hash = "#/dashboard";
      render();
    } catch (err) {
      errBox.innerHTML = errorBox(err instanceof ApiError ? err.message : "Gagal mengganti password.");
    }
  });
}
