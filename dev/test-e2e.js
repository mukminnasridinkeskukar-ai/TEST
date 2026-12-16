/**
 * TEST - Pengujian E2E otomatis (backend, lewat HTTP seperti produksi).
 * Menjalankan dev server (pg-mem, in-memory) lalu menguji:
 * login 2 peran, pembatasan akses, input skor, perhitungan otomatis,
 * multi-penguji, critical fail, penguncian, koreksi ber-alasan, PDF,
 * keamanan API (CSRF, lockout, akun nonaktif, SQL injection), audit log.
 *
 * Jalankan:  npm test
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, "out");
mkdirSync(OUT_DIR, { recursive: true });

const PORT = 8790;
const BASE = `http://127.0.0.1:${PORT}`;
const BOOTSTRAP_TOKEN = "e2e-bootstrap-token";

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { passed++; console.log("   PASS", name); }
  else {
    failed++;
    const detail = extra !== undefined ? " :: " + JSON.stringify(extra)?.slice(0, 240) : "";
    failures.push(name + detail);
    console.log("   FAIL", name, detail);
  }
}
const near = (a, b, eps = 1e-6) => a !== null && b !== null && Math.abs(a - b) < eps;
const fmt2 = (n) => Number(n).toFixed(2).replace(".", ",");

// ── klien HTTP dengan cookie jar sederhana ──
function client() {
  let jar = "";
  return {
    jarValue() { return jar; },
    async call(method, path, body, opts = {}) {
      const headers = {};
      if (jar) headers.cookie = jar;
      if (body !== undefined) headers["content-type"] = "application/json";
      if (method !== "GET") headers["x-test-csrf"] = "1";
      if (opts.origin) headers.origin = opts.origin;
      const res = await fetch(BASE + path, {
        method, headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: "manual",
      });
      const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const c of sc) {
        const kv = c.split(";")[0];
        if (kv.startsWith("test_session=")) jar = kv === "test_session=" ? "" : kv;
      }
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 200) }; }
      return { status: res.status, json, headers: res.headers };
    },
    get(path, opts) { return this.call("GET", path, undefined, opts); },
    post(path, body, opts) { return this.call("POST", path, body, opts); },
    put(path, body, opts) { return this.call("PUT", path, body, opts); },
  };
}

// ── formula referensi (verifikasi independen) ──
const matVal = (s) => (s.reduce((a, b) => a + b, 0) / (s.length * 4)) * 100;
const skillsRef = (list, bobot) => {
  let t = 0, b = 0;
  list.forEach((s, i) => { t += matVal(s) * bobot[i]; b += bobot[i]; });
  return t / b;
};
const wawRef = (list) => (list.reduce((a, b) => a + b, 0) / (list.length * 5)) * 100;

// ── start dev server ──
console.log("Menyiapkan dev server...");
const child = spawn(process.execPath, [join(__dirname, "dev-server.js")], {
  env: { ...process.env, PORT: String(PORT), BOOTSTRAP_TOKEN },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", () => {});
child.stderr.on("data", (d) => console.error("[server]", String(d).trim()));

let up = false;
for (let i = 0; i < 50 && !up; i++) {
  try { await fetch(BASE + "/api/public/config"); up = true; } catch { await new Promise((r) => setTimeout(r, 300)); }
}
if (!up) { console.error("Dev server gagal berjalan"); child.kill(); process.exit(1); }

try {
  const admin = client(), a1 = client(), a2 = client(), anon = client(), tmp = client();

  // ══ A. BOOTSTRAP & LOGIN ══
  console.log("\nA. Bootstrap & login");
  let r = await anon.post("/api/bootstrap", { token: "salah", username: "x", password: "password1", full_name: "X" });
  check("A1 bootstrap token salah ditolak 403", r.status === 403, r.status);
  r = await anon.post("/api/bootstrap", { token: BOOTSTRAP_TOKEN, username: "admin", password: "Admin!23456", full_name: "Super Admin Dinkes", email: "admin@dinkes.test" });
  check("A2 bootstrap superadmin pertama sukses", r.status === 200 && r.json.ok === true, r.json);
  r = await anon.post("/api/bootstrap", { token: BOOTSTRAP_TOKEN, username: "other", password: "password1", full_name: "Other" });
  check("A3 bootstrap kedua ditolak 409", r.status === 409, r.status);
  r = await anon.post("/api/auth/login", { login: "admin", password: "salahbanget" });
  check("A4 login password salah 401", r.status === 401, r.status);
  r = await admin.post("/api/auth/login", { login: "admin", password: "Admin!23456" });
  check("A5 login superadmin sukses", r.status === 200 && r.json.user.role === "superadmin", r.json);
  r = await admin.get("/api/auth/me");
  check("A6 sesi me mengenali superadmin", r.status === 200 && r.json.user?.role === "superadmin", r.json);

  r = await admin.post("/api/admin/users", { username: "penguji1", password: "Temp!23456", full_name: "Budi Penguji Satu", nip: "198001012000121001", role: "assessor" });
  check("A7 buat akun penguji1", r.status === 200 && r.json.ok, r.json);
  r = await a1.post("/api/auth/login", { login: "penguji1", password: "Temp!23456" });
  check("A8 login penguji1 sukses", r.status === 200 && r.json.user.must_change_password === true, r.json);
  r = await a1.get("/api/assessor/participants");
  check("A9 wajib ganti password memblokir aktivitas (403)", r.status === 403 && r.json.error === "MUST_CHANGE_PASSWORD", r.status);
  r = await a1.post("/api/auth/change-password", { old_password: "Temp!23456", new_password: "Penguji!23456" });
  check("A10 ganti password sukses", r.status === 200, r.json);
  r = await a1.get("/api/assessor/participants");
  check("A11 daftar peserta penguji1 (kosong) 200", r.status === 200 && Array.isArray(r.json.peserta), r.status);

  // ══ B. PEMBATASAN AKSES ══
  console.log("\nB. Pembatasan akses peran");
  r = await a1.get("/api/admin/users");
  check("B1 assessor ditolak lihat users (403)", r.status === 403, r.status);
  r = await a1.post("/api/admin/peserta", { reg_no: "X", full_name: "X", profesi: "X" });
  check("B2 assessor ditolak buat peserta (403)", r.status === 403, r.status);
  r = await a1.get("/api/admin/settings");
  check("B3 assessor ditolak lihat settings (403)", r.status === 403, r.status);
  r = await anon.get("/api/dashboard");
  check("B4 tanpa login ditolak (401)", r.status === 401, r.status);
  r = await a1.put("/api/admin/settings", { bobot_skills: 60, bobot_wawancara: 40 });
  check("B5 assessor ditolak ubah bobot (403)", r.status === 403, r.status);

  // ══ C. PESERTA ══
  console.log("\nC. Manajemen peserta");
  const pesertaData = [
    { reg_no: "REG-2026-001", full_name: "Andi Perawat", profesi: "Perawat", formasi: "Perawat PSC 119", unit_penempatan: "PSC 119 Tenggarong" },
    { reg_no: "REG-2026-002", full_name: "Sari Perawat", profesi: "Perawat", formasi: "Perawat PSC 119", unit_penempatan: "PSC 119 Muara Jawa" },
    { reg_no: "REG-2026-003", full_name: "'; DROP TABLE users;--", profesi: "Perawat", formasi: "Perawat PSC 119", unit_penempatan: "<script>alert(1)</script>" },
  ];
  for (const p of pesertaData) {
    r = await admin.post("/api/admin/peserta", p);
    check(`C buat peserta ${p.reg_no}`, r.status === 200 && r.json.ok, r.json);
  }
  r = await admin.post("/api/admin/peserta", { reg_no: "REG-2026-001", full_name: "Dup", profesi: "Perawat" });
  check("C duplikat nomor registrasi ditolak 409", r.status === 409, r.status);
  r = await admin.get("/api/admin/peserta");
  check("C daftar peserta berisi 3", r.json.peserta?.length === 3, r.json.peserta?.length);
  r = await admin.get("/api/admin/peserta?q=andi");
  check("C pencarian nama bekerja", r.json.peserta?.length === 1, r.json.peserta);
  r = await admin.get("/api/admin/peserta?q=muara jawa");
  check("C pencarian unit bekerja", r.json.peserta?.length === 1, r.json.peserta);
  const p1 = r.json.peserta.find(() => true); // urut nama; ambil via q di bawah
  r = await admin.get("/api/admin/peserta?q=REG-2026-001");
  const P1 = r.json.peserta[0];
  r = await admin.get("/api/admin/peserta?q=REG-2026-002");
  const P2 = r.json.peserta[0];
  check("C ID peserta terambil", Boolean(P1?.id && P2?.id));
  r = await admin.get("/api/admin/users");
  check("C tabel users tetap utuh setelah input injection", r.status === 200 && Array.isArray(r.json.users) && r.json.users.length >= 1, r.status);

  // ══ D. PENGATURAN MULTI-PENGUJI ══
  console.log("\nD. Pengaturan (2 penguji wajib)");
  r = await admin.put("/api/admin/settings", { required_assessors: 2 });
  check("D set required_assessors=2", r.status === 200, r.json);

  // ══ E. SKOR SKILLS PENGUJI1 ══
  console.log("\nE. Input Skills Test (penguji1)");
  r = await a1.get(`/api/assessor/skill/${P1.id}`);
  const instr = r.json.instrument;
  const byMateri = {};
  for (const ind of instr.indikator) (byMateri[ind.materi_id] = byMateri[ind.materi_id] || []).push(ind);
  const bhd = instr.materi.find((m) => m.name.includes("BHD"));
  check("E instrumen skills 5 materi", instr.materi.length === 5, instr.materi.length);
  check("E total indikator 24", instr.indikator.length === 24, instr.indikator.length);
  check("E ada indikator kritis", instr.indikator.filter((i) => i.is_critical).length >= 2);

  const bhdIds = byMateri[bhd.id].map((i) => i.id);
  const partial = Object.fromEntries(bhdIds.map((id, i) => [id, [4, 4, 4, 3, 4][i]]));
  r = await a1.put(`/api/assessor/skill/${P1.id}`, { scores: partial });
  check("E1 simpan skor parsial sukses", r.status === 200 && r.json.saved === 5, r.json);
  check("E1 nilai BHD parsial = 95,00", near(r.json.mine.nilai.perMateri.find((m) => m.id === bhd.id)?.value, 95), r.json.mine.nilai);
  r = await a1.get(`/api/assessor/skill/${P1.id}`);
  check("E2 skor parsial terpanggil kembali", Object.keys(r.json.mine.skillMap).length === 5, r.json.mine);

  // skor penuh
  const full = {};
  const pattern = { [bhd.id]: [4, 4, 4, 3, 4] };
  for (const [mid, inds] of Object.entries(byMateri)) {
    const pat = pattern[mid] || Array(inds.length).fill(mid === "m-triage" || mid === "m-komunikasi" ? 4 : 3);
    inds.forEach((ind, i) => { full[ind.id] = pat[i % pat.length]; });
  }
  r = await a1.put(`/api/assessor/skill/${P1.id}`, { scores: full });
  const expSkills1 = skillsRef(
    [[4, 4, 4, 3, 4], [3, 3, 3, 3, 3], [3, 3, 3, 3, 3], [4, 4, 4, 4], [4, 4, 4, 4, 4]],
    [25, 15, 20, 20, 20]
  );
  check("E3 nilai skills penguji1 = 90 (referensi formula)", near(r.json.mine.nilai.total, expSkills1), { got: r.json.mine.nilai.total, exp: expSkills1 });

  r = await a1.get(`/api/assessor/wawancara/${P1.id}`);
  const waw = r.json.instrument;
  check("E instrumen wawancara 10 komponen", waw.length === 10, waw.length);
  const wawScores = Object.fromEntries(waw.map((k) => [k.id, 3]));
  r = await a1.put(`/api/assessor/wawancara/${P1.id}`, { scores: wawScores });
  const expWaw1 = wawRef(Array(10).fill(3));
  check("E4 nilai wawancara penguji1 = 60", near(r.json.mine.nilai.total, expWaw1), r.json.mine.nilai.total);
  const na1 = expSkills1 * 0.7 + expWaw1 * 0.3;
  check("E5 NA penguji1 = 81", near(r.json.mine.na, na1), r.json.mine.na);
  check("E6 status masih pending (1/2 penguji)", r.json.status === "pending", r.json.status);

  // ══ F. META PENGUJI1 ══
  console.log("\nF. Catatan & rekomendasi");
  r = await a1.put(`/api/assessor/meta/${P1.id}`, { catatan: "Teknik BHD baik.", rekomendasi: "Rekomendasi Tidak Valid" });
  check("F1 rekomendasi di luar enum ditolak 400", r.status === 400, r.status);
  r = await a1.put(`/api/assessor/meta/${P1.id}`, { catatan: "Teknik BHD baik, perlu latihan AED.", rekomendasi: "Direkomendasikan dengan pertimbangan" });
  check("F2 meta tersimpan, penilaian penguji1 lengkap", r.status === 200 && r.json.complete === true, r.json);
  r = await a1.put(`/api/assessor/meta/${P1.id}`, { critical_fail: true });
  check("F3 critical fail tanpa catatan ditolak 400", r.status === 400, r.status);
  r = await a1.put(`/api/assessor/meta/${P1.id}`, { catatan: "Teknik BHD baik, perlu latihan AED.", rekomendasi: "Direkomendasikan dengan pertimbangan" });
  check("F4 meta kembali normal", r.status === 200 && r.json.complete === true, r.json);
  r = await admin.get(`/api/admin/results/${P1.id}`);
  check("F5 status agregat masih pending", r.json.assessment?.status === "pending", r.json.assessment?.status);

  // ══ G. MULTI-PENGUJI (penguji2) ══
  console.log("\nG. Multi-penguji");
  r = await admin.post("/api/admin/users", { username: "penguji2", password: "Temp!23456", full_name: "Citra Penguji Dua", nip: "198202022003122002", role: "assessor" });
  r = await a2.post("/api/auth/login", { login: "penguji2", password: "Temp!23456" });
  check("G1 login penguji2", r.status === 200, r.status);
  r = await a2.post("/api/auth/change-password", { old_password: "Temp!23456", new_password: "Penguji2!2345" });
  check("G2 penguji2 ganti password", r.status === 200, r.status);
  r = await a2.get("/api/assessor/results");
  check("G3 penguji2 belum melihat hasil apa pun", r.json.results?.length === 0, r.json.results);

  const full2 = Object.fromEntries(instr.indikator.map((ind) => [ind.id, 2]));
  r = await a2.put(`/api/assessor/skill/${P1.id}`, { scores: full2 });
  const expSkills2 = skillsRef([2, 2, 2, 2, 2].map((s) => [4, 5, 5, 4, 5].map(() => s)), [25, 15, 20, 20, 20]);
  check("G4 nilai skills penguji2 = 50", near(r.json.mine.nilai.total, 50), r.json.mine.nilai.total);
  const waw2 = Object.fromEntries(waw.map((k) => [k.id, 4]));
  r = await a2.put(`/api/assessor/wawancara/${P1.id}`, { scores: waw2 });
  check("G5 nilai wawancara penguji2 = 80", near(r.json.mine.nilai.total, 80), r.json.mine.nilai.total);
  r = await a2.put(`/api/assessor/meta/${P1.id}`, {
    catatan: "Performa di bawah standar pada skenario trauma.",
    rekomendasi: "Tidak direkomendasikan",
    critical_fail: true,
    critical_note: "Melewatkan pemeriksaan jalan napas pada pasien tidak responsif (keselamatan pasien).",
  });
  check("G6 meta penguji2 lengkap + critical fail", r.status === 200 && r.json.complete && r.json.status === "final", r.json);

  // agregat & imutabilitas skor antar penguji
  r = await a1.get(`/api/assessor/skill/${P1.id}`);
  check("G7 skor penguji1 tidak tertimpa (BHD kompresi tetap 3)", r.json.mine.skillMap[bhdIds[3]] === 3, r.json.mine.skillMap);
  r = await admin.get(`/api/admin/results/${P1.id}`);
  const asm = r.json.assessment;
  const na1x = asm.assessors.find((x) => x.assessor_name === "Budi Penguji Satu")?.na;
  const na2x = asm.assessors.find((x) => x.assessor_name === "Citra Penguji Dua")?.na;
  check("G8 NA penguji1 tetap 81", near(na1x, 81), na1x);
  check("G9 NA penguji2 = 59", near(na2x, 59), na2x);
  const expAvgSkills = (expSkills1 + 50) / 2, expAvgWaw = (expWaw1 + 80) / 2;
  const expNA = expAvgSkills * 0.7 + expAvgWaw * 0.3;
  check("G10 agregat skills = rata-rata antar penguji (70)", near(asm.avg.skills, expAvgSkills), asm.avg.skills);
  check("G11 NA akhir = 70 (rata-rata komponen)", near(asm.avg.na, expNA), asm.avg.na);
  check("G12 status final (2/2 penguji lengkap)", asm.status === "final", asm.status);
  check("G13 critical fail tercatat terpisah (YA)", asm.critical.criticalFail === true, asm.critical);
  check("G14 rekomendasi dipaksa tidak direkomendasikan", asm.avg.computedRecommendation === "Tidak direkomendasikan", asm.avg.computedRecommendation);
  check("G15 kategori 70 = Cukup", asm.avg.category === "Cukup", asm.avg.category);

  // ══ H. PDF ══
  console.log("\nH. PDF berita acara");
  r = await a1.call("GET", `/api/pdf/${P1.id}`);
  check("H1 penguji1 unduh PDF sukses", r.status === 200 && r.headers.get("content-type") === "application/pdf", r.status);
  const dl = await fetch(BASE + `/api/pdf/${P1.id}`, { headers: { cookie: a1.jarValue() } });
  const dlBuf = Buffer.from(await dl.arrayBuffer());
  writeFileSync(join(OUT_DIR, "berita_acara_P1.pdf"), dlBuf);
  check("H2 PDF valid (%PDF magic, >2KB)", dlBuf.subarray(0, 5).toString() === "%PDF-" && dlBuf.length > 2000, dlBuf.length);
  r = await a2.get(`/api/pdf/${P2.id}`);
  check("H3 penguji2 ditolak PDF peserta yang belum dinilai (403)", r.status === 403, r.status);
  r = await admin.call("GET", `/api/pdf/${P1.id}`);
  check("H4 admin unduh PDF sukses", r.status === 200, r.status);
  r = await admin.get(`/api/pdf/${P2.id}`);
  check("H5 admin ditolak PDF tanpa penilaian (409)", r.status === 409, r.status);

  // ══ I. PENGUNCIAN ══
  console.log("\nI. Penguncian hasil");
  r = await admin.post(`/api/admin/results/${P1.id}/lock`, {});
  check("I1 kunci hasil sukses", r.status === 200, r.json);
  r = await admin.get(`/api/admin/results/${P1.id}`);
  check("I2 status locked", r.json.assessment?.status === "locked", r.json.assessment?.status);
  check("I2 snapshot tersimpan dengan NA", near(r.json.assessment?.result?.snapshot?.na ?? -1, expNA), r.json.assessment?.result?.snapshot);
  r = await a1.put(`/api/assessor/skill/${P1.id}`, { scores: partial });
  check("I3 penguji1 edit skor setelah kunci ditolak 423", r.status === 423, r.status);
  r = await a2.put(`/api/assessor/meta/${P1.id}`, { catatan: "x", rekomendasi: "Direkomendasikan" });
  check("I4 penguji2 edit meta setelah kunci ditolak 423", r.status === 423, r.status);
  r = await admin.post(`/api/admin/results/${P1.id}/unlock`, {});
  check("I5 unlock tanpa alasan ditolak 400", r.status === 400, r.status);
  r = await admin.post(`/api/admin/results/${P1.id}/unlock`, { reason: "Verifikasi ulang kompresi dada diperlukan" });
  check("I6 unlock dengan alasan sukses", r.status === 200, r.json);
  r = await admin.get("/api/admin/audit?action=RESULT_UNLOCKED");
  check("I7 audit RESULT_UNLOCKED mencatat alasan", r.json.audit?.[0]?.details?.includes("Verifikasi ulang") , r.json.audit?.[0]);

  // ══ J. KOREKSI SKOR SUPERADMIN ══
  console.log("\nJ. Koreksi skor (audit trail)");
  r = await admin.post("/api/admin/corrections", {
    peserta_id: P1.id, module: "skill", target_id: bhdIds[3], assessor_id: (await admin.get(`/api/admin/results/${P1.id}`)).json.assessment.assessors.find((x) => x.assessor_name === "Citra Penguji Dua").assessor_id,
    new_score: 0, reason: "Verifikasi ulang: kompresi dada tidak mencapai kedalaman minimum",
  });
  check("J1 koreksi skor sukses", r.status === 200, r.json);
  r = await admin.get("/api/admin/audit?action=SCORE_CORRECTED");
  const corr = r.json.audit?.[0];
  check("J2 audit koreksi memuat nilai lama/baru/alasan", corr?.details?.includes("nilai_lama") && corr?.details?.includes("alasan"), corr?.details);
  r = await admin.get(`/api/admin/results/${P1.id}`);
  const na2After = r.json.assessment.assessors.find((x) => x.assessor_name === "Citra Penguji Dua")?.na;
  const expSkills2After = ((matVal([2, 2, 2, 0, 2]) * 25) + (50 * 15) + (50 * 20) + (50 * 20) + (50 * 20)) / 100;
  check("J3 NA penguji2 turun sesuai koreksi", near(na2After, expSkills2After * 0.7 + 80 * 0.3), na2After);
  r = await admin.post(`/api/admin/results/${P1.id}/lock`, { reason: "Penilaian final" });
  check("J4 kunci ulang setelah koreksi", r.status === 200, r.json);

  // ══ K. KEAMANAN API ══
  console.log("\nK. Keamanan API");
  r = await a1.put(`/api/assessor/skill/${P2.id}`, { scores: full });
  check("K1 peserta aktif tanpa masalah bisa dinilai penguji lain", r.status === 200, r.status);
  r = await a1.put(`/api/assessor/skill/${P2.id}`, { scores: full }, { origin: "https://evil.example" });
  check("K2 request mutasi origin asing ditolak (CSRF) 403", r.status === 403, r.status);
  // akun nonaktif
  const users = (await admin.get("/api/admin/users")).json.users;
  const penguji2 = users.find((u) => u.username === "penguji2");
  r = await admin.post(`/api/admin/users/${penguji2.id}/set-active`, { is_active: false });
  check("K3 nonaktifkan akun sukses", r.status === 200, r.json);
  r = await a2.get("/api/assessor/participants");
  check("K4 sesi akun nonaktif ditolak 401", r.status === 401, r.status);
  r = await a2.post("/api/auth/login", { login: "penguji2", password: "Penguji2!2345" });
  check("K5 akun nonaktif tidak bisa login 403", r.status === 403, r.status);
  // lockout percobaan gagal
  await admin.post("/api/admin/users", { username: "userlock", password: "Password!123", full_name: "User Lock Test", role: "assessor" });
  let last;
  for (let i = 0; i < 5; i++) last = await tmp.post("/api/auth/login", { login: "userlock", password: "totally-wrong" });
  check("K6 5x gagal login terkunci 429", last.status === 429, last.status);
  last = await tmp.post("/api/auth/login", { login: "userlock", password: "Password!123" });
  check("K7 password benar pun ditolak saat terkunci", last.status === 429, last.status);
  // pengaturan bobot
  r = await admin.put("/api/admin/settings", { bobot_skills: 60, bobot_wawancara: 30 });
  check("K8 bobot total != 100 ditolak 400", r.status === 400, r.status);
  r = await admin.put("/api/admin/settings", { bobot_skills: 60, bobot_wawancara: 40 });
  check("K9 bobot 60/40 diterima", r.status === 200, r.json);
  r = await admin.put("/api/admin/settings", { bobot_skills: 70, bobot_wawancara: 30 });
  check("K10 bobot dikembalikan 70/30", r.status === 200, r.status);
  // instrumen editable admin
  r = await admin.post("/api/admin/instruments/skill-materi", { name: "Materi Uji Coba", bobot: 10, position: 9 });
  check("K11 tambah materi sukses", r.status === 200, r.json);
  const newMateriId = r.json.id;
  r = await admin.get("/api/admin/instruments");
  check("K12 bobot total menjadi 110", r.json.bobot_total === 110, r.json.bobot_total);
  r = await admin.put(`/api/admin/instruments/skill-materi/${newMateriId}`, { is_active: false });
  check("K13 nonaktifkan materi uji coba", r.status === 200, r.json);
  r = await admin.get("/api/admin/instruments");
  check("K14 bobot total kembali 100", r.json.bobot_total === 100, r.json.bobot_total);

  // ══ L. DASHBOARD, REKAP, AUDIT, LOGOUT ══
  console.log("\nL. Dashboard, rekap, audit, logout");
  r = await admin.get("/api/dashboard");
  check("L1 dashboard totals lengkap", r.json.totals?.peserta === 3 && typeof r.json.totals.rataNa === "number", r.json.totals);
  check("L2 rekap per profesi ada", (r.json.byProfesi?.length ?? 0) >= 1, r.json.byProfesi);
  check("L3 aktivitas terbaru ada (admin)", (r.json.recent?.length ?? 0) > 0);
  r = await a1.get("/api/dashboard");
  check("L4 dashboard assessor tanpa aktivitas global", Array.isArray(r.json.recent) && r.json.recent.length === 0, r.json.recent);
  r = await admin.get("/api/admin/recap");
  check("L5 rekapitulasi ringkasan tersedia", Array.isArray(r.json.summary) && r.json.summary.length >= 1, r.json.summary);
  r = await admin.get("/api/admin/audit?action=SCORE_SAVED");
  check("L6 audit filter SCORE_SAVED berisi entri", (r.json.audit?.length ?? 0) >= 3, r.json.audit?.length);
  r = await a1.get("/api/assessor/results");
  const myRes = r.json.results?.find((x) => x.id === P1.id);
  check("L7 hasil penguji1 memuat nilai sendiri + agregat", near(myRes?.my?.na, 81) && myRes?.aggregate?.na !== null, myRes);
  r = await a1.post("/api/auth/logout", {});
  check("L8 logout sukses", r.status === 200, r.status);
  r = await a1.get("/api/auth/me");
  check("L9 sesi setelah logout tidak ada", r.json.user === null || r.json.user === undefined, r.json);

  console.log("\n════════ HASIL PENGUJIAN ════════");
  console.log(`PASS: ${passed}   FAIL: ${failed}`);
  if (failures.length) {
    console.log("\nDetail kegagalan:");
    for (const f of failures) console.log(" -", f);
  }
} catch (err) {
  failed++;
  console.error("\nFATAL:", err);
} finally {
  child.kill("SIGTERM");
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}
