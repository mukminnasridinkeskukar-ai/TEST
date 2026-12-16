/** TEST - Bootstrap SPA: router hash, shell aplikasi, guard peran. */
import { api } from "./api.js";
import { esc, toast, spinner } from "./ui.js";
import { renderLogin, renderForceChange } from "./views/auth.js";
import { renderDashboard } from "./views/dashboard.js";
import { renderPeserta } from "./views/peserta.js";
import { renderAssessList, renderSkillForm, renderWawancaraForm } from "./views/assess.js";
import { renderResults, renderResultDetail, renderDownloadPage } from "./views/results.js";
import { renderProfile } from "./views/profile.js";
import {
  renderUsers, renderInstrumenSkill, renderInstrumenWawancara,
  renderBobot, renderRecap, renderAudit, renderSistem,
} from "./views/admin.js";

export const state = { user: null, publicConfig: null };

const BOTH = ["superadmin", "assessor"];
const routes = [
  { re: /^#\/login$/, public: true, view: (c) => renderLogin(c) },
  { re: /^#\/dashboard$/, roles: BOTH, view: (c) => renderDashboard(c) },
  { re: /^#\/peserta$/, roles: BOTH, view: (c) => renderPeserta(c) },
  { re: /^#\/assess\/skill$/, roles: ["assessor"], view: (c) => renderAssessList(c, "skill") },
  { re: /^#\/assess\/skill\/([^/]+)$/, roles: ["assessor"], view: (c, m) => renderSkillForm(c, m[0]) },
  { re: /^#\/assess\/wawancara$/, roles: ["assessor"], view: (c) => renderAssessList(c, "wawancara") },
  { re: /^#\/assess\/wawancara\/([^/]+)$/, roles: ["assessor"], view: (c, m) => renderWawancaraForm(c, m[0]) },
  { re: /^#\/hasil$/, roles: BOTH, view: (c) => renderResults(c) },
  { re: /^#\/hasil\/([^/]+)$/, roles: BOTH, view: (c, m) => renderResultDetail(c, m[0]) },
  { re: /^#\/pdf$/, roles: BOTH, view: (c) => renderDownloadPage(c) },
  { re: /^#\/profil$/, roles: BOTH, view: (c) => renderProfile(c) },
  { re: /^#\/admin\/users$/, roles: ["superadmin"], view: (c) => renderUsers(c) },
  { re: /^#\/admin\/instrumen-skill$/, roles: ["superadmin"], view: (c) => renderInstrumenSkill(c) },
  { re: /^#\/admin\/instrumen-wawancara$/, roles: ["superadmin"], view: (c) => renderInstrumenWawancara(c) },
  { re: /^#\/admin\/bobot$/, roles: ["superadmin"], view: (c) => renderBobot(c) },
  { re: /^#\/admin\/rekap$/, roles: ["superadmin"], view: (c) => renderRecap(c) },
  { re: /^#\/admin\/audit$/, roles: ["superadmin"], view: (c) => renderAudit(c) },
  { re: /^#\/admin\/sistem$/, roles: ["superadmin"], view: (c) => renderSistem(c) },
];

const NAV = [
  { href: "#/dashboard", label: "Dashboard", roles: BOTH },
  { href: "#/peserta", label: "Data Peserta", roles: ["superadmin"] },
  { href: "#/peserta", label: "Daftar Peserta", roles: ["assessor"] },
  { href: "#/assess/skill", label: "Input Skills Test", roles: ["assessor"] },
  { href: "#/assess/wawancara", label: "Input Wawancara", roles: ["assessor"] },
  { href: "#/admin/instrumen-skill", label: "Instrumen Skills Test", roles: ["superadmin"] },
  { href: "#/admin/instrumen-wawancara", label: "Instrumen Wawancara", roles: ["superadmin"] },
  { href: "#/admin/bobot", label: "Bobot & Kelulusan", roles: ["superadmin"] },
  { href: "#/admin/users", label: "Manajemen Users", roles: ["superadmin"] },
  { href: "#/hasil", label: "Hasil Penilaian", roles: BOTH },
  { href: "#/admin/rekap", label: "Rekapitulasi", roles: ["superadmin"] },
  { href: "#/pdf", label: "Download PDF", roles: BOTH },
  { href: "#/admin/audit", label: "Audit Log", roles: ["superadmin"] },
  { href: "#/admin/sistem", label: "Pengaturan Sistem", roles: ["superadmin"] },
  { href: "#/profil", label: "Profil Akun", roles: BOTH },
];

document.addEventListener("test:unauthorized", () => {
  if (state.user) {
    state.user = null;
    toast("Sesi berakhir. Silakan login kembali.", "warn");
  }
  location.hash = "#/login";
  render();
});

function currentRoute() {
  const hash = location.hash || "#/dashboard";
  for (const r of routes) {
    const m = hash.match(r.re);
    if (m) return { route: r, params: m.slice(1) };
  }
  return null;
}

export function render() {
  const root = document.getElementById("app-root");
  const found = currentRoute();
  const hash = location.hash || "#/dashboard";

  // Belum login
  if (!state.user) {
    document.title = "Login — " + (window.TEST_CONFIG.APP_NAME || "TEST");
    root.innerHTML = "";
    renderLogin(root);
    return;
  }
  // Wajib ganti password
  if (state.user.must_change_password) {
    root.innerHTML = "";
    renderForceChange(root);
    return;
  }

  if (!found) {
    location.hash = "#/dashboard";
    return;
  }
  const { route, params } = found;
  if (route.public) { location.hash = "#/dashboard"; return; }
  if (route.roles && !route.roles.includes(state.user.role)) {
    toast("Halaman tidak tersedia untuk peran Anda.", "warn");
    location.hash = "#/dashboard";
    return;
  }

  root.innerHTML = `
    <header class="app-header">
      <div class="header-inner">
        <div class="brand">
          <div class="brand-logo" aria-hidden="true"></div>
          <div class="brand-text">
            <strong>TEST</strong>
            <span>Terpadu Evaluasi Seleksi Tenaga</span>
          </div>
        </div>
        <div class="header-user">
          <div class="user-info">
            <span class="user-name">${esc(state.user.full_name)}</span>
            <span class="user-role">${state.user.role === "superadmin" ? "Superadmin" : "Tim Rekrutmen"}</span>
          </div>
          <button id="btn-logout" class="btn btn-outline-light btn-sm">Keluar</button>
        </div>
      </div>
      <nav class="app-nav" aria-label="Menu utama">
        ${NAV.filter((n) => n.roles.includes(state.user.role)).map((n) =>
          `<a href="${n.href}" class="nav-link ${hash === n.href || (n.href === "#/dashboard" && hash === "#/dashboard") ? "active" : ""}">${esc(n.label)}</a>`
        ).join("")}
      </nav>
    </header>
    <main class="app-main"><div id="view">${spinner()}</div></main>
    <footer class="app-footer">
      Dinas Kesehatan Kabupaten Kutai Kartanegara — sistem penilaian seleksi tenaga kesehatan
    </footer>`;
  root.querySelector("#btn-logout").addEventListener("click", async () => {
    try { await api.post("/api/auth/logout", {}); } catch { /* abaikan */ }
    state.user = null;
    location.hash = "#/login";
    render();
  });
  markActiveNav(hash);

  const view = document.getElementById("view");
  route.view(view, params);
}

export function markActiveNav(hash) {
  document.querySelectorAll(".app-nav .nav-link").forEach((a) => {
    const isCurrent = a.getAttribute("href") === hash ||
      (hash.startsWith("#/assess/") && (a.getAttribute("href") || "").startsWith("#/assess/"));
    a.classList.toggle("active", isCurrent);
  });
}

export function setUser(user) { state.user = user; render(); }

async function boot() {
  try {
    const [me, cfg] = await Promise.all([
      api.get("/api/auth/me", { noRedirect: true }),
      api.get("/api/public/config", { noRedirect: true }).catch(() => null),
    ]);
    state.publicConfig = cfg || null;
    state.user = me?.user || null;
  } catch {
    state.user = null;
  }
  if (!location.hash) location.hash = state.user ? "#/dashboard" : "#/login";
  render();
}

window.addEventListener("hashchange", render);
boot();
