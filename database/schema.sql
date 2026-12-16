-- ============================================================================
-- TEST (Terpadu Evaluasi Seleksi Tenaga)
-- Skema database Neon PostgreSQL
-- Terapkan dengan:  npm run apply-db            (menjalankan schema + seed)
--   atau via Neon SQL Editor: jalankan isi file ini terlebih dahulu.
-- Idempotent: aman dijalankan berulang (CREATE IF NOT EXISTS / ON CONFLICT).
-- ============================================================================

-- ── AKUN & SESI ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id                   TEXT PRIMARY KEY,
  username             TEXT NOT NULL UNIQUE,
  email                TEXT UNIQUE,
  password_hash        TEXT NOT NULL,           -- PBKDF2-SHA256, format iterasi:salt:hash
  full_name            TEXT NOT NULL,
  nip                  TEXT,
  role                 TEXT NOT NULL CHECK (role IN ('superadmin', 'assessor')),
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  signature_image      TEXT,                    -- data URL PNG/JPG tanda tangan (opsional)
  failed_attempts      INTEGER NOT NULL DEFAULT 0,
  locked_until         TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL,
  updated_at           TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  ip         TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

-- ── PENGATURAN SISTEM (nilai JSON disimpan sebagai TEXT) ────────────────────
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL
);

-- ── FORMASI / PROFESI YANG DINILAI ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS formasi (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  profesi    TEXT NOT NULL,
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL
);

-- ── PESERTA ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS peserta (
  id              TEXT PRIMARY KEY,
  reg_no          TEXT NOT NULL UNIQUE,
  full_name       TEXT NOT NULL,
  profesi         TEXT NOT NULL,
  formasi         TEXT,
  unit_penempatan TEXT,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_peserta_name ON peserta(full_name);

-- ── INSTRUMEN SKILLS TEST ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS skill_materi (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  bobot     INTEGER NOT NULL CHECK (bobot BETWEEN 0 AND 100),
  position  INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS skill_indikator (
  id          TEXT PRIMARY KEY,
  materi_id   TEXT NOT NULL REFERENCES skill_materi(id) ON DELETE CASCADE,
  text        TEXT NOT NULL,
  is_critical BOOLEAN NOT NULL DEFAULT FALSE,
  position    INTEGER NOT NULL DEFAULT 0,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS idx_indikator_materi ON skill_indikator(materi_id);

-- ── INSTRUMEN WAWANCARA ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS wawancara_komponen (
  id        TEXT PRIMARY KEY,
  text      TEXT NOT NULL,
  position  INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

-- ── SKOR PER PENGUJI (tidak pernah saling menimpa) ─────────────────────────
CREATE TABLE IF NOT EXISTS skill_scores (
  id           TEXT PRIMARY KEY,
  peserta_id   TEXT NOT NULL REFERENCES peserta(id) ON DELETE CASCADE,
  assessor_id  TEXT NOT NULL REFERENCES users(id),
  indikator_id TEXT NOT NULL REFERENCES skill_indikator(id) ON DELETE CASCADE,
  score        INTEGER NOT NULL CHECK (score BETWEEN 0 AND 4),
  updated_at   TIMESTAMPTZ NOT NULL,
  UNIQUE (peserta_id, assessor_id, indikator_id)
);
CREATE INDEX IF NOT EXISTS idx_skill_scores_peserta ON skill_scores(peserta_id);

CREATE TABLE IF NOT EXISTS wawancara_scores (
  id          TEXT PRIMARY KEY,
  peserta_id  TEXT NOT NULL REFERENCES peserta(id) ON DELETE CASCADE,
  assessor_id TEXT NOT NULL REFERENCES users(id),
  komponen_id TEXT NOT NULL REFERENCES wawancara_komponen(id) ON DELETE CASCADE,
  score       INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  updated_at  TIMESTAMPTZ NOT NULL,
  UNIQUE (peserta_id, assessor_id, komponen_id)
);
CREATE INDEX IF NOT EXISTS idx_wawancara_scores_peserta ON wawancara_scores(peserta_id);

-- Catatan, rekomendasi, dan penanda critical fail per penguji.
-- critical_fail tercatat TERPISAH dari nilai numerik.
CREATE TABLE IF NOT EXISTS assessment_meta (
  id             TEXT PRIMARY KEY,
  peserta_id     TEXT NOT NULL REFERENCES peserta(id) ON DELETE CASCADE,
  assessor_id    TEXT NOT NULL REFERENCES users(id),
  catatan        TEXT,
  rekomendasi    TEXT CHECK (rekomendasi IS NULL OR rekomendasi IN
                   ('Direkomendasikan',
                    'Direkomendasikan dengan pertimbangan',
                    'Tidak direkomendasikan')),
  critical_fail  BOOLEAN NOT NULL DEFAULT FALSE,
  critical_note  TEXT,
  updated_at     TIMESTAMPTZ NOT NULL,
  UNIQUE (peserta_id, assessor_id)
);

-- ── HASIL AKHIR & PENGUNCIAN ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS results (
  peserta_id TEXT PRIMARY KEY REFERENCES peserta(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending', 'final', 'locked')),
  snapshot   TEXT,                 -- JSON hasil saat dikunci (audit nilai terkunci)
  locked_by  TEXT,
  locked_at  TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL
);

-- ── AUDIT TRAIL ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  actor_id   TEXT,
  actor_name TEXT,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  details    TEXT,                -- JSON: sebelum/sesudah, alasan, dll.
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_log(actor_id);

-- ── PENANDATANGAN RESMI (di luar tim penilai, mis. Kepala Dinas) ───────────
CREATE TABLE IF NOT EXISTS signatories (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  nip             TEXT,
  jabatan         TEXT NOT NULL,
  role_label      TEXT NOT NULL DEFAULT 'Mengetahui',
  signature_image TEXT,           -- data URL PNG/JPG (opsional)
  position        INTEGER NOT NULL DEFAULT 0,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE
);
