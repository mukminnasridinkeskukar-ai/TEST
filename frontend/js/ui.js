/** TEST - Helper UI: escape XSS, toast, modal, format tanggal Indonesia, chip status. */

export function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function fmtDateTime(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta",
  }).format(d);
}
export function fmtDate(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat("id-ID", { dateStyle: "long", timeZone: "Asia/Jakarta" }).format(d);
}
export function nowClock() {
  return new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Jakarta",
  }).format(new Date());
}

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

// ── Toast ───────────────────────────────────────────────────────────────────
export function toast(message, type = "info", ms = 3200) {
  const root = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.setAttribute("role", "status");
  el.textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 350);
  }, ms);
}

// ── Modal ───────────────────────────────────────────────────────────────────
export function openModal({ title, body, actions = [], wide = false, onClose }) {
  const root = document.getElementById("modal-root");
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal ${wide ? "modal-wide" : ""}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head">
        <h3>${esc(title)}</h3>
        <button class="modal-x" aria-label="Tutup">&times;</button>
      </div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot"></div>
    </div>`;
  const close = () => { overlay.remove(); if (onClose) onClose(); };
  overlay.querySelector(".modal-x").addEventListener("click", close);
  const foot = overlay.querySelector(".modal-foot");
  for (const act of actions) {
    const b = document.createElement("button");
    b.className = "btn " + (act.className || "btn-ghost");
    b.textContent = act.label;
    b.addEventListener("click", () => act.onClick ? act.onClick(close, overlay) : close());
    foot.appendChild(b);
  }
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  root.appendChild(overlay);
  return { close, overlay };
}

export function confirmDialog(title, message, okLabel = "Ya, lanjutkan") {
  return new Promise((resolve) => {
    let settled = false;
    const decide = (v) => { if (!settled) { settled = true; resolve(v); } };
    openModal({
      title,
      body: `<p class="confirm-text">${esc(message)}</p>`,
      actions: [
        { label: "Batal", className: "btn-ghost", onClick: (close) => { decide(false); close(); } },
        { label: okLabel, className: "btn-primary", onClick: (close) => { decide(true); close(); } },
      ],
      onClose: () => decide(false),
    });
  });
}

// ── Chip & badge ────────────────────────────────────────────────────────────
export function statusChip(status) {
  const map = {
    pending: ["Menunggu penguji", "chip-gray"],
    final: ["Lengkap — menunggu kunci", "chip-blue"],
    locked: ["Terkunci / disahkan", "chip-teal"],
  };
  const [label, cls] = map[status] || [status, "chip-gray"];
  return `<span class="chip ${cls}">${esc(label)}</span>`;
}

export function critBadge(flag) {
  return flag
    ? `<span class="chip chip-red" title="Kesalahan kritis tercatat terpisah dari nilai">Critical fail</span>`
    : "";
}

export function spinner(label = "Memuat…") {
  return `<div class="loading"><span class="spin"></span> ${esc(label)}</div>`;
}

export function errorBox(message) {
  return `<div class="error-box">${esc(message)}</div>`;
}

/** Skor 0-4 / 1-5 sebagai tombol segmented (ramah sentuh). */
export function scoreButtons({ min, max, value, onPick, name }) {
  const wrap = document.createElement("div");
  wrap.className = "score-btns";
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", name || "Pilih skor");
  for (let v = min; v <= max; v++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "score-btn" + (value === v ? " active" : "");
    b.textContent = String(v);
    b.dataset.value = String(v);
    b.addEventListener("click", () => {
      wrap.querySelectorAll(".score-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      onPick(v);
    });
    wrap.appendChild(b);
  }
  return wrap;
}

export function emptyState(message) {
  return `<div class="empty">${esc(message)}</div>`;
}
