/**
 * TEST - Route PDF: berita acara hasil penilaian per peserta.
 * Hak akses: superadmin (semua peserta), assessor (peserta yang dinilainya
 * dan penilaiannya sudah lengkap). Dokumen ber-watermark DRAFT bila belum
 * dikunci; identitas penilai diambil dari akun yang benar-benar menilai.
 */
import * as store from "../store.js";
import { loadAssessment, getActiveSettings, deriveStatus } from "../service.js";
import { buildResultPdf } from "../pdf.js";
import { binaryResponse } from "../respond.js";
import { ApiError } from "../validate.js";
import { fmt2 } from "../calc.js";

export const pdfRoutes = [
  {
    method: "GET", re: /^\/api\/pdf\/([^/]+)$/, roles: ["superadmin", "assessor"],
    handler: async (ctx, pesertaId) => {
      const a = await loadAssessment(ctx.env, pesertaId);
      if (!a) throw new ApiError(404, "NOT_FOUND", "Peserta tidak ditemukan");

      const status = deriveStatus(a);
      if (ctx.user.role === "assessor") {
        const mine = a.assessors.find((x) => x.assessor_id === ctx.user.id);
        if (!mine) throw new ApiError(403, "FORBIDDEN", "Anda belum menilai peserta ini");
        if (!mine.complete) {
          throw new ApiError(409, "CONFLICT", "Lengkapi skor skills, wawancara, dan rekomendasi Anda terlebih dahulu");
        }
      } else if (a.completedCount === 0) {
        throw new ApiError(409, "CONFLICT", "Belum ada penilaian lengkap untuk peserta ini");
      }

      const settingsRaw = await store.getSettings(ctx.env);
      const settings = await getActiveSettings(ctx.env);

      // Tanggal penilaian: aktivitas skor terakhir (otomatis)
      const acts = a.assessors.map((x) => x.last_activity).filter(Boolean).map((t) => new Date(t).getTime());
      const tanggalPenilaian = acts.length ? formatId(new Date(Math.max(...acts))) : "-";

      // Blok tanda tangan: identitas dari akun penilai yang benar-benar menilai
      const signatureBlocks = [];
      for (const asr of a.assessors.filter((x) => x.complete)) {
        let label = "Penguji";
        if (asr.has_skill && asr.has_wawancara) label = "Penguji Skills Test & Wawancara";
        else if (asr.has_skill) label = "Penguji Skills Test";
        else if (asr.has_wawancara) label = "Penguji Wawancara";
        const u = await store.getUserById(ctx.env, asr.assessor_id);
        signatureBlocks.push({
          label, name: asr.assessor_name, nip: asr.assessor_nip,
          image: u?.signature_image || null,
        });
      }
      const signatoryBlocks = await store.getSignatoriesFull(ctx.env);

      const statusInfo =
        status === "locked"
          ? { kind: "locked", label: `DISAHKAN / TERKUNCI (${formatId(a.result.locked_at ? new Date(a.result.locked_at) : new Date())})` }
          : status === "final"
            ? { kind: "draft", label: "DRAFT - LENGKAP, BELUM DIKUNCI SUPERADMIN" }
            : { kind: "draft", label: "DRAFT - PENILAIAN BELUM LENGKAP" };

      const payload = {
        kop: {
          line1: settingsRaw.instansi_baris1 || "PEMERINTAH KABUPATEN KUTAI KARTANEGARA",
          line2: settingsRaw.instansi_baris2 || "DINAS KESEHATAN",
          address: settingsRaw.instansi_alamat || "",
        },
        kegiatan: settingsRaw.kegiatan_nama || "",
        status: statusInfo,
        peserta: a.peserta,
        tanggalPenilaian,
        skillRows: a.avg.perMateri,
        skillTotal: a.avg.skills,
        wawRows: a.avg.perKomponen,
        wawTotal: a.avg.wawancara,
        weights: settings.weights,
        na: a.avg.na,
        category: a.avg.category,
        recommendation: a.avg.computedRecommendation,
        critical: { criticalFail: a.critical.criticalFail, notes: a.critical.notes },
        catatanList: a.metas.map((m) => ({
          assessor: m.assessor_name, catatan: m.catatan, rekomendasi: m.rekomendasi,
        })),
        signatureBlocks,
        signatoryBlocks,
        generatedAt: formatId(new Date()),
      };

      const bytes = await buildResultPdf(payload);
      await store.writeAudit(ctx.env, {
        actor_id: ctx.user.id, actor_name: ctx.user.full_name, action: "PDF_DOWNLOADED",
        entity: "results", entity_id: pesertaId,
        details: { reg_no: a.peserta.reg_no, status }, ip: ctx.ip,
      });
      const safeName = String(a.peserta.reg_no).replace(/[^A-Za-z0-9_-]/g, "_");
      return binaryResponse(ctx.request, ctx.env, bytes, "application/pdf",
        `Berita_Acara_Hasil_Penilaian_${safeName}.pdf`);
    },
  },
];

function formatId(date) {
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "long", timeStyle: "short", timeZone: "Asia/Jakarta",
  }).format(date);
}
