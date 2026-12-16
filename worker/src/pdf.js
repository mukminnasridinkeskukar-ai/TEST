/**
 * TEST - Generator PDF Berita Acara Hasil Penilaian (pdf-lib, A4 siap cetak).
 * Semua angka diambil dari data yang tersimpan di database (lewat service layer).
 * Tanda tangan: RUANG KOSONG untuk tanda tangan basah + gambar tanda tangan resmi
 * bila superadmin mengunggahnya. Sistem TIDAK pernah memalsukan tanda tangan.
 */
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { fmt2 } from "./calc.js";

const NAVY = rgb(0.059, 0.165, 0.263);   // #0F2A43
const TEAL = rgb(0.055, 0.486, 0.486);   // #0E7C7B
const GRAY = rgb(0.45, 0.47, 0.5);
const DARK = rgb(0.13, 0.13, 0.15);
const RED = rgb(0.7, 0.15, 0.15);
const LIGHT = rgb(0.93, 0.95, 0.96);

const A4W = 595.28, A4H = 841.89;
const MARGIN = 40;
const CONTENT_W = A4W - 2 * MARGIN;

function sanitize(text) {
  // StandardFonts (WinAnsi) tidak mendukung beberapa karakter — bersihkan aman
  return String(text ?? "")
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");
}

export async function buildResultPdf(d) {
  const pdf = await PDFDocument.create();
  pdf.setTitle("Berita Acara Hasil Penilaian - " + sanitize(d.peserta.full_name));
  pdf.setAuthor(sanitize(d.kop.line1 + " " + d.kop.line2));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  let page = pdf.addPage([A4W, A4H]);
  let y = A4H - MARGIN;

  const T = (text, x, yy, { size = 10, b = false, color = DARK, align = "left", width } = {}) => {
    text = sanitize(text);
    const f = b ? bold : font;
    let xx = x;
    if (align === "center") xx = x + (width - f.widthOfTextAtSize(text, size)) / 2;
    if (align === "right") xx = x + width - f.widthOfTextAtSize(text, size);
    page.drawText(text, { x: xx, y: yy, size, font: f, color });
  };
  const wrap = (text, maxWidth, size, f) => {
    text = sanitize(text);
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = "";
    for (const w of words) {
      const cand = cur ? cur + " " + w : w;
      if (f.widthOfTextAtSize(cand, size) <= maxWidth) cur = cand;
      else { if (cur) lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  };
  const space = (h) => { y -= h; };
  const ensure = (h) => {
    if (y - h < 56) { page = pdf.addPage([A4W, A4H]); y = A4H - MARGIN; }
  };
  const hline = (yy, width, thickness = 1, color = DARK) => {
    page.drawLine({ start: { x: MARGIN, y: yy }, end: { x: MARGIN + width, y: yy }, thickness, color });
  };

  // ── KOP ──────────────────────────────────────────────────────────────────
  T(d.kop.line1, MARGIN, y, { size: 13, b: true, align: "center", width: CONTENT_W }); space(15);
  T(d.kop.line2, MARGIN, y, { size: 12, b: true, align: "center", width: CONTENT_W }); space(12);
  if (d.kop.address) {
    T(d.kop.address, MARGIN, y, { size: 8.5, color: GRAY, align: "center", width: CONTENT_W }); space(10);
  }
  hline(y, CONTENT_W, 2, NAVY); space(3);
  hline(y, CONTENT_W, 0.7, TEAL); space(18);

  // ── JUDUL ────────────────────────────────────────────────────────────────
  T("BERITA ACARA HASIL PENILAIAN", MARGIN, y, { size: 11.5, b: true, align: "center", width: CONTENT_W }); space(14);
  T("UJI KETERAMPILAN DAN WAWANCARA", MARGIN, y, { size: 11, b: true, align: "center", width: CONTENT_W }); space(14);
  T("SELEKSI TENAGA KESEHATAN", MARGIN, y, { size: 11, b: true, align: "center", width: CONTENT_W }); space(6);
  if (d.kegiatan) {
    T(d.kegiatan, MARGIN, y, { size: 9.5, color: GRAY, align: "center", width: CONTENT_W }); space(14);
  }
  T("Nomor : ........................................................", MARGIN, y, { size: 9.5 }); space(14);

  const statusColor = d.status.kind === "locked" ? TEAL : RED;
  T(`Status dokumen: ${d.status.label}`, MARGIN, y, { size: 9, b: true, color: statusColor });
  T(`Dicetak: ${d.generatedAt}`, MARGIN, y, { size: 8, color: GRAY, align: "right", width: CONTENT_W });
  space(16);

  // ── IDENTITAS PESERTA ────────────────────────────────────────────────────
  T("A. IDENTITAS PESERTA", MARGIN, y, { size: 10.5, b: true }); space(15);
  const ident = [
    ["Nama lengkap", d.peserta.full_name],
    ["Nomor registrasi", d.peserta.reg_no],
    ["Profesi", d.peserta.profesi],
    ["Formasi/unit penempatan", d.peserta.formasi || (d.peserta.unit_penempatan || "-")],
    ["Tanggal penilaian", d.tanggalPenilaian],
  ];
  for (const [k, v] of ident) {
    T(k, MARGIN + 10, y, { size: 9.5 });
    T(": " + v, MARGIN + 165, y, { size: 9.5 });
    space(13.5);
  }
  space(4);

  // ── TABEL SKILLS TEST ────────────────────────────────────────────────────
  ensure(60 + d.skillRows.length * 16 + 20);
  T("B. HASIL UJI KETERAMPILAN (SKILLS TEST)", MARGIN, y, { size: 10.5, b: true }); space(6);
  y = drawTable(
    page, y,
    [
      { w: 26, label: "No." }, { w: 274, label: "Materi Uji" }, { w: 45, label: "Bobot", align: "right" },
      { w: 90, label: "Skor (0-4)", align: "right" }, { w: 80, label: "Nilai", align: "right" },
    ],
    d.skillRows.map((r, i) => [
      String(i + 1), r.name, String(r.bobot),
      r.raw === null || r.raw === undefined ? "-" : `${fmt2(r.raw)} / 4`,
      r.value === null || r.value === undefined ? "-" : fmt2(r.value),
    ]),
    [[ "Total Nilai Skills Test", `${fmt2(d.skillTotal)}` ]],
    font, bold
  );
  space(12);

  // ── TABEL WAWANCARA ──────────────────────────────────────────────────────
  ensure(60 + d.wawRows.length * 16 + 20);
  T("C. HASIL WAWANCARA", MARGIN, y, { size: 10.5, b: true }); space(6);
  y = drawTable(
    page, y,
    [
      { w: 26, label: "No." }, { w: 334, label: "Komponen Penilaian" },
      { w: 75, label: "Skor (1-5)", align: "right" }, { w: 80, label: "Nilai", align: "right" },
    ],
    d.wawRows.map((r, i) => [
      String(i + 1), r.text,
      r.score === null || r.score === undefined ? "-" : `${fmt2(r.score)} / 5`,
      r.score === null || r.score === undefined ? "-" : fmt2((r.score / 5) * 100),
    ]),
    [["Total Nilai Wawancara", `${fmt2(d.wawTotal)}`]],
    font, bold
  );
  space(12);

  // ── REKAPITULASI ─────────────────────────────────────────────────────────
  ensure(150);
  T("D. REKAPITULASI HASIL", MARGIN, y, { size: 10.5, b: true }); space(6);
  const recRows = [
    [`Nilai Skills Test (bobot ${d.weights.skills}%)`, fmt2(d.skillTotal)],
    [`Nilai Wawancara (bobot ${d.weights.wawancara}%)`, fmt2(d.wawTotal)],
    [`NILAI AKHIR (Skills x ${d.weights.skills}% + Wawancara x ${d.weights.wawancara}%)`, fmt2(d.na)],
    ["Kategori hasil", d.category ?? "-"],
    ["Kesalahan kritis (critical fail)", d.critical.criticalFail ? "YA - LIHAT CATATAN" : "Tidak ada"],
    ["Rekomendasi sistem (otomatis)", d.recommendation ?? "-"],
  ];
  y = drawTable(page, y,
    [{ w: CONTENT_W - 140, label: "Komponen" }, { w: 140, label: "Hasil", align: "right" }],
    recRows, [], font, bold
  );
  space(12);

  // ── CRITICAL FAIL ────────────────────────────────────────────────────────
  if (d.critical.criticalFail) {
    ensure(60 + d.critical.notes.length * 26);
    const boxTop = y + 12;
    page.drawRectangle({ x: MARGIN, y: y - 24 - d.critical.notes.length * 26, width: CONTENT_W,
      height: 36 + d.critical.notes.length * 26, borderColor: RED, borderWidth: 1.2, color: rgb(1, 0.96, 0.96) });
    T("PERHATIAN: TERIDENTIFIKASI KESALAHAN KRITIS (CRITICAL FAIL)", MARGIN + 8, y, { size: 9.5, b: true, color: RED });
    space(13);
    T("Kesalahan tindakan yang membahayakan keselamatan pasien - tercatat terpisah dari nilai numerik.", MARGIN + 8, y, { size: 8.5, color: DARK });
    space(13);
    for (const n of d.critical.notes) {
      const lines = wrap(`${n.assessor}: ${n.note || "-"}`, CONTENT_W - 24, 8.5, font);
      for (const ln of lines) { T(ln, MARGIN + 8, y, { size: 8.5, color: RED }); space(11); }
      space(2);
    }
    y = Math.min(y, boxTop - 36 - d.critical.notes.length * 26) - 4;
  }
  space(6);

  // ── CATATAN PENGUJI ──────────────────────────────────────────────────────
  if (d.catatanList.length) {
    ensure(60);
    T("E. CATATAN PENGUJI", MARGIN, y, { size: 10.5, b: true }); space(14);
    for (const c of d.catatanList) {
      ensure(40);
      T(`${c.assessor} - Rekomendasi: ${c.rekomendasi ?? "-"}`, MARGIN, y, { size: 9.5, b: true }); space(12);
      const lines = wrap(c.catatan || "-", CONTENT_W - 16, 9, font);
      for (const ln of lines) { ensure(14); T(ln, MARGIN + 10, y, { size: 9, color: DARK }); space(12); }
      space(6);
    }
    space(6);
  }

  // ── TANDA TANGAN ─────────────────────────────────────────────────────────
  ensure(140);
  T("F. PENGESAHAN", MARGIN, y, { size: 10.5, b: true }); space(8);
  T(`Tanggal pengesahan mengikuti tanggal penilaian: ${d.tanggalPenilaian}`, MARGIN, y, { size: 8.5, color: GRAY }); space(14);

  const allBlocks = [
    ...d.signatureBlocks,
    ...d.signatoryBlocks.map((s) => ({ label: `${s.role_label} - ${s.jabatan}`, name: s.name, nip: s.nip, image: s.image })),
  ];
  const CELL_W = (CONTENT_W - 20) / 2;
  for (let i = 0; i < allBlocks.length; i += 2) {
    ensure(120);
    const pair = allBlocks.slice(i, i + 2);
    for (let j = 0; j < pair.length; j++) {
      const bx = MARGIN + j * (CELL_W + 20);
      const blk = pair[j];
      const bf = bold;
      const labelLines = wrap(blk.label, CELL_W, 9, bf);
      let ly = y;
      for (const ln of labelLines) {
        page.drawText(sanitize(ln), { x: bx, y: ly, size: 9, font: bf, color: NAVY });
        ly -= 12;
      }
      // Ruang tanda tangan basah (atau gambar tanda tangan resmi bila ada)
      if (blk.image) {
        try {
          const isPng = blk.image.includes("image/png");
          const bytes = base64ToBytes(blk.image.split(",")[1]);
          const img = isPng ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
          const scale = Math.min(110 / img.width, 38 / img.height);
          page.drawImage(img, { x: bx + CELL_W / 2 - (img.width * scale) / 2, y: ly - img.height * scale - 2, width: img.width * scale, height: img.height * scale });
        } catch { /* gambar tidak valid: biarkan ruang kosong */ }
      }
      page.drawLine({ start: { x: bx + 30, y: ly - 42 }, end: { x: bx + CELL_W - 30, y: ly - 42 }, thickness: 0.6, color: GRAY });
      page.drawText(sanitize("Nama    : " + (blk.name || "........................................")), { x: bx, y: ly - 54, size: 9, font, color: DARK });
      page.drawText(sanitize("NIP        : " + (blk.nip || "........................................")), { x: bx, y: ly - 66, size: 9, font, color: DARK });
    }
    y -= 82;
  }
  space(8);
  ensure(30);
  T(`Dokumen dihasilkan otomatis oleh sistem TEST pada ${d.generatedAt}.`, MARGIN, y, { size: 7.5, color: GRAY });
  T("Sah bersama tanda tangan basah seluruh penguji pada dokumen cetak ini.", MARGIN, y - 10, { size: 7.5, color: GRAY });

  return await pdf.save();
}

function drawTable(page, startY, cols, rows, totalRows, font, bold) {
  const x0 = MARGIN;
  const headerH = 18, rowH = 15;
  let y = startY - headerH;
  // header
  page.drawRectangle({ x: x0, y, width: cols.reduce((s, c) => s + c.w, 0), height: headerH, color: TEAL });
  let cx = x0;
  for (const c of cols) {
    const text = sanitize(c.label);
    const tw = bold.widthOfTextAtSize(text, 8.5);
    const tx = c.align === "right" ? cx + c.w - tw - 5 : cx + 5;
    page.drawText(text, { x: tx, y: y + 5, size: 8.5, font: bold, color: rgb(1, 1, 1) });
    cx += c.w;
  }
  y -= rowH;
  let i = 0;
  for (const row of rows) {
    if (i % 2 === 1) {
      page.drawRectangle({ x: x0, y, width: cols.reduce((s, c) => s + c.w, 0), height: rowH, color: LIGHT });
    }
    cx = x0;
    for (let j = 0; j < cols.length; j++) {
      const c = cols[j];
      const text = sanitize(row[j] ?? "");
      const f = i % 2 === 0 ? font : font;
      const tw = f.widthOfTextAtSize(text, 8.5);
      const tx = c.align === "right" ? cx + c.w - tw - 5 : cx + 5;
      page.drawText(text, { x: Math.min(tx, cx + c.w - 5), y: y + 4, size: 8.5, font: f, color: DARK });
      cx += c.w;
    }
    hlineRow(page, y, cols, x0);
    y -= rowH;
    i++;
  }
  for (const total of totalRows) {
    page.drawRectangle({ x: x0, y, width: cols.reduce((s, c) => s + c.w, 0), height: rowH, color: rgb(0.85, 0.92, 0.92) });
    const label = sanitize(total[0]);
    page.drawText(label, { x: x0 + 5, y: y + 4, size: 8.5, font: bold, color: NAVY });
    const val = sanitize(total[1]);
    const tw = bold.widthOfTextAtSize(val, 9);
    page.drawText(val, { x: x0 + cols.reduce((s, c) => s + c.w, 0) - tw - 5, y: y + 4, size: 9, font: bold, color: NAVY });
    y -= rowH;
  }
  // border luar
  const height = (startY - y);
  page.drawRectangle({ x: x0, y: y, width: cols.reduce((s, c) => s + c.w, 0), height, borderColor: NAVY, borderWidth: 0.8 });
  return y;
}

function hlineRow(page, y, cols, x0) {
  let cx = x0;
  for (const c of cols) {
    page.drawLine({ start: { x: cx, y }, end: { x: cx + c.w, y }, thickness: 0.4, color: rgb(0.75, 0.78, 0.8) });
    cx += c.w;
  }
}

function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
