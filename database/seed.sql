-- ============================================================================
-- TEST - Data awal (konfigurasi, BUKAN data produksi/dummy peserta)
-- Instrumen default: Perawat PSC 119 sesuai ketentuan Dinas Kesehatan
-- Kutai Kartanegara. Superadmin dapat mengubah seluruh konfigurasi ini
-- melalui menu Instrumen & Pengaturan Sistem setelah akun superadmin dibuat.
-- Idempotent: ON CONFLICT DO NOTHING (tidak menimpa hasil penilaian).
-- ============================================================================

-- ── Pengaturan default ──────────────────────────────────────────────────────
INSERT INTO settings (key, value, updated_at) VALUES
  ('instansi_baris1', '"PEMERINTAH KABUPATEN KUTAI KARTANEGARA"', NOW()),
  ('instansi_baris2', '"DINAS KESEHATAN"', NOW()),
  ('instansi_alamat', '""', NOW()),
  ('kegiatan_nama', '"Seleksi Tenaga Kesehatan"', NOW()),
  ('bobot_skills', '70', NOW()),
  ('bobot_wawancara', '30', NOW()),
  ('required_assessors', '1', NOW()),
  ('kategori', '[{"min":85,"label":"Sangat Baik"},{"min":75,"label":"Baik"},{"min":65,"label":"Cukup"},{"min":0,"label":"Kurang"}]', NOW()),
  ('rekomendasi_rules', '{"sangat_baik_min":85,"pertimbangan_min":65,"critical_fail_policy":"force_not_recommended"}', NOW()),
  ('sesi_kedaluwarsa_jam', '8', NOW())
ON CONFLICT (key) DO NOTHING;

-- ── Formasi default ─────────────────────────────────────────────────────────
INSERT INTO formasi (id, name, profesi, created_at) VALUES
  ('formasi-psc119', 'Perawat PSC 119', 'Perawat', NOW())
ON CONFLICT (id) DO NOTHING;

-- ── Instrumen Skills Test: Perawat PSC 119 (bobot total = 100) ─────────────
INSERT INTO skill_materi (id, name, bobot, position) VALUES
  ('m-bhd',        'Bantuan Hidup Dasar (BHD/CPR)',                    25, 1),
  ('m-jalan-napas','Penanganan kegawatdaruratan jalan napas',          15, 2),
  ('m-trauma',     'Penanganan trauma dan kecelakaan lalu lintas',     20, 3),
  ('m-triage',     'Triage dan penilaian kondisi pasien',              20, 4),
  ('m-komunikasi', 'Komunikasi dan serah terima pasien',               20, 5)
ON CONFLICT (id) DO NOTHING;

INSERT INTO skill_indikator (id, materi_id, text, is_critical, position) VALUES
  -- BHD
  ('i-bhd-1', 'm-bhd', 'Memeriksa respons dan kesadaran pasien dengan benar', FALSE, 1),
  ('i-bhd-2', 'm-bhd', 'Memastikan lokasi aman dan memanggil bantuan', FALSE, 2),
  ('i-bhd-3', 'm-bhd', 'Memeriksa pernapasan dan nadi dalam waktu maksimal 10 detik', FALSE, 3),
  ('i-bhd-4', 'm-bhd', 'Melakukan kompresi dada 100-120 kali/menit sedalam 5-6 cm', TRUE, 4),
  ('i-bhd-5', 'm-bhd', 'Melakukan ventilasi dengan rasio 30:2 dan mengoperasikan AED', FALSE, 5),
  -- Jalan napas
  ('i-jn-1', 'm-jalan-napas', 'Mengenali tanda obstruksi jalan napas', FALSE, 1),
  ('i-jn-2', 'm-jalan-napas', 'Membuka jalan napas (head tilt-chin lift / jaw thrust) dengan tepat', TRUE, 2),
  ('i-jn-3', 'm-jalan-napas', 'Memasang OPA/NPA sesuai indikasi', FALSE, 3),
  ('i-jn-4', 'm-jalan-napas', 'Melakukan suction jalan napas dengan teknik aman', FALSE, 4),
  ('i-jn-5', 'm-jalan-napas', 'Memberikan oksigen sesuai kondisi (kanul/mask/non-rebreather)', FALSE, 5),
  -- Trauma
  ('i-tr-1', 'm-trauma', 'Melakukan primary survey (ABCDE) secara sistematis', FALSE, 1),
  ('i-tr-2', 'm-trauma', 'Menghentikan perdarahan eksternal (kompresi/bandage/tourniquet)', TRUE, 2),
  ('i-tr-3', 'm-trauma', 'Melakukan imobilisasi fraktur dengan splint', FALSE, 3),
  ('i-tr-4', 'm-trauma', 'Melakukan imobilisasi tersangka c-spine (collar & sandaran)', FALSE, 4),
  ('i-tr-5', 'm-trauma', 'Melakukan pertolongan awal luka bakar', FALSE, 5),
  -- Triage
  ('i-tg-1', 'm-triage', 'Menerapkan triase (START) untuk penentuan prioritas', FALSE, 1),
  ('i-tg-2', 'm-triage', 'Memeriksa tanda vital secara cepat dan tepat', FALSE, 2),
  ('i-tg-3', 'm-triage', 'Menentukan kebutuhan tindakan lanjut/rujukan', FALSE, 3),
  ('i-tg-4', 'm-triage', 'Mendokumentasikan hasil penilaian awal pasien', FALSE, 4),
  -- Komunikasi
  ('i-km-1', 'm-komunikasi', 'Berkomunikasi sopan dan empati dengan pasien/keluarga', FALSE, 1),
  ('i-km-2', 'm-komunikasi', 'Melaporkan kondisi pasien dengan metode SBAR', FALSE, 2),
  ('i-km-3', 'm-komunikasi', 'Mendokumentasikan serah terima pasien secara lengkap', FALSE, 3),
  ('i-km-4', 'm-komunikasi', 'Berkoordinasi dengan tim dan petugas di lokasi kejadian', FALSE, 4),
  ('i-km-5', 'm-komunikasi', 'Mematuhi prosedur K3RS dan penggunaan APD', FALSE, 5)
ON CONFLICT (id) DO NOTHING;

-- ── Instrumen Wawancara (skala 1-5) ────────────────────────────────────────
INSERT INTO wawancara_komponen (id, text, position) VALUES
  ('w-01', 'Motivasi dan komitmen', 1),
  ('w-02', 'Pemahaman tugas dan fungsi PSC 119', 2),
  ('w-03', 'Pengetahuan kegawatdaruratan', 3),
  ('w-04', 'Komunikasi dan empati', 4),
  ('w-05', 'Pengendalian emosi', 5),
  ('w-06', 'Kerja sama tim', 6),
  ('w-07', 'Pengambilan keputusan', 7),
  ('w-08', 'Disiplin dan tanggung jawab', 8),
  ('w-09', 'Kesiapan kerja shift dan mobilisasi', 9),
  ('w-10', 'Etika profesi', 10)
ON CONFLICT (id) DO NOTHING;
