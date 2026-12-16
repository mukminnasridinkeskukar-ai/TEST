/**
 * TEST - Store layer: SATU tempat untuk semua query SQL (parameterized, anti SQL injection).
 * Tidak ada query dinamis dari input pengguna; filter hanya lewat parameter $n.
 */
import { uuid, nowIso } from "./validate.js";

const T = nowIso;

// ── SETTINGS ────────────────────────────────────────────────────────────────
export async function getSettings(env) {
  const { rows } = await env.db.query("SELECT key, value FROM settings");
  const out = {};
  for (const r of rows) { try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; } }
  return out;
}

export async function getSetting(env, key) {
  const { rows } = await env.db.query("SELECT value FROM settings WHERE key = $1", [key]);
  if (!rows.length) return undefined;
  try { return JSON.parse(rows[0].value); } catch { return rows[0].value; }
}

export async function putSetting(env, key, value, actorId) {
  await env.db.query(
    `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1,$2,$3,$4)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
    [key, JSON.stringify(value ?? null), actorId, T()]
  );
}

// ── USERS ───────────────────────────────────────────────────────────────────
export async function findUserByLogin(env, login) {
  const { rows } = await env.db.query(
    `SELECT * FROM users WHERE LOWER(username) = LOWER($1) OR (email IS NOT NULL AND LOWER(email) = LOWER($1)) LIMIT 1`,
    [String(login).trim()]
  );
  return rows[0] || null;
}
export async function getUserById(env, id) {
  const { rows } = await env.db.query("SELECT * FROM users WHERE id = $1", [id]);
  return rows[0] || null;
}
export async function listUsers(env) {
  const { rows } = await env.db.query(
    `SELECT id, username, email, full_name, nip, role, is_active, must_change_password,
            (signature_image IS NOT NULL) AS has_signature, created_at, updated_at
       FROM users ORDER BY role DESC, username`
  );
  return rows;
}
export async function insertUser(env, u) {
  await env.db.query(
    `INSERT INTO users (id, username, email, password_hash, full_name, nip, role,
                        is_active, must_change_password, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [u.id, u.username, u.email, u.password_hash, u.full_name, u.nip || null,
     u.role, u.is_active ?? true, u.must_change_password ?? true, T(), T()]
  );
}
export async function updateUser(env, id, fields) {
  const cols = [], vals = [];
  let i = 1;
  for (const [k, v] of Object.entries(fields)) { cols.push(`${k} = $${i++}`); vals.push(v); }
  cols.push(`updated_at = $${i++}`); vals.push(T());
  vals.push(id);
  await env.db.query(`UPDATE users SET ${cols.join(", ")} WHERE id = $${i}`, vals);
}
export async function countActiveSuperadmins(env, excludeId) {
  const { rows } = await env.db.query(
    `SELECT COUNT(*)::int AS n FROM users WHERE role = 'superadmin' AND is_active AND id <> $1`,
    [excludeId || ""]
  );
  return rows[0].n;
}
export async function anySuperadminExists(env) {
  const { rows } = await env.db.query(
    `SELECT COUNT(*)::int AS n FROM users WHERE role = 'superadmin' AND is_active`
  );
  return rows[0].n > 0;
}
export async function deleteSessionsOfUser(env, userId) {
  await env.db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
}

// ── SESSIONS ────────────────────────────────────────────────────────────────
export async function purgeExpiredSessions(env) {
  await env.db.query("DELETE FROM sessions WHERE expires_at < $1", [T()]);
}

// ── FORMASI ─────────────────────────────────────────────────────────────────
export async function listFormasi(env, includeInactive = false) {
  const { rows } = await env.db.query(
    `SELECT * FROM formasi ${includeInactive ? "" : "WHERE is_active"} ORDER BY name`
  );
  return rows;
}
export async function insertFormasi(env, f) {
  await env.db.query(
    "INSERT INTO formasi (id, name, profesi, is_active, created_at) VALUES ($1,$2,$3,$4,$5)",
    [f.id, f.name, f.profesi, f.is_active ?? true, T()]
  );
}
export async function updateFormasi(env, id, fields) {
  const sets = [], vals = [];
  let i = 1;
  for (const [k, v] of Object.entries(fields)) { sets.push(`${k} = $${i++}`); vals.push(v); }
  vals.push(id);
  await env.db.query(`UPDATE formasi SET ${sets.join(", ")} WHERE id = $${i}`, vals);
}

// ── PESERTA ─────────────────────────────────────────────────────────────────
export async function listPeserta(env, { q, profesi, formasi, includeInactive = false } = {}) {
  const conds = [], vals = [];
  let i = 1;
  if (!includeInactive) { conds.push(`p.is_active`); }
  if (q) {
    conds.push(`(LOWER(p.full_name) LIKE LOWER('%' || $${i} || '%')
      OR LOWER(p.reg_no) LIKE LOWER('%' || $${i} || '%')
      OR LOWER(COALESCE(p.profesi,'')) LIKE LOWER('%' || $${i} || '%')
      OR LOWER(COALESCE(p.unit_penempatan,'')) LIKE LOWER('%' || $${i} || '%'))`);
    vals.push(String(q).trim()); i++;
  }
  if (profesi) { conds.push(`LOWER(p.profesi) = LOWER($${i++})`); vals.push(profesi); }
  if (formasi) { conds.push(`LOWER(COALESCE(p.formasi,'')) = LOWER($${i++})`); vals.push(formasi); }
  const where = conds.length ? "WHERE " + conds.join(" AND ") : "";
  const { rows } = await env.db.query(
    `SELECT p.* FROM peserta p ${where} ORDER BY p.full_name`, vals
  );
  return rows;
}
export async function getPeserta(env, id) {
  const { rows } = await env.db.query("SELECT * FROM peserta WHERE id = $1", [id]);
  return rows[0] || null;
}
export async function regNoExists(env, regNo, excludeId) {
  const { rows } = await env.db.query(
    "SELECT COUNT(*)::int AS n FROM peserta WHERE LOWER(reg_no) = LOWER($1) AND id <> $2",
    [regNo, excludeId || ""]
  );
  return rows[0].n > 0;
}
export async function insertPeserta(env, p) {
  await env.db.query(
    `INSERT INTO peserta (id, reg_no, full_name, profesi, formasi, unit_penempatan,
                          is_active, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [p.id, p.reg_no, p.full_name, p.profesi, p.formasi || null, p.unit_penempatan || null,
     true, p.created_by || null, T(), T()]
  );
}
export async function updatePeserta(env, id, fields) {
  const sets = [], vals = [];
  let i = 1;
  for (const [k, v] of Object.entries(fields)) { sets.push(`${k} = $${i++}`); vals.push(v); }
  sets.push(`updated_at = $${i++}`); vals.push(T());
  vals.push(id);
  await env.db.query(`UPDATE peserta SET ${sets.join(", ")} WHERE id = $${i}`, vals);
}

// ── INSTRUMEN ───────────────────────────────────────────────────────────────
export async function getSkillInstrument(env, includeInactive = false) {
  const materi = (await env.db.query(
    `SELECT * FROM skill_materi ${includeInactive ? "" : "WHERE is_active"} ORDER BY position`
  )).rows;
  const ind = (await env.db.query(
    `SELECT * FROM skill_indikator ${includeInactive ? "" : "WHERE is_active"} ORDER BY position`
  )).rows;
  return { materi, indikator: ind };
}
export async function getWawancaraInstrument(env, includeInactive = false) {
  return (await env.db.query(
    `SELECT * FROM wawancara_komponen ${includeInactive ? "" : "WHERE is_active"} ORDER BY position`
  )).rows;
}
export async function getMateri(env, id) {
  const { rows } = await env.db.query("SELECT * FROM skill_materi WHERE id = $1", [id]);
  return rows[0] || null;
}
export async function getIndikator(env, id) {
  const { rows } = await env.db.query("SELECT * FROM skill_indikator WHERE id = $1", [id]);
  return rows[0] || null;
}
export async function getKomponen(env, id) {
  const { rows } = await env.db.query("SELECT * FROM wawancara_komponen WHERE id = $1", [id]);
  return rows[0] || null;
}
export async function insertSkillMateri(env, m) {
  await env.db.query(
    "INSERT INTO skill_materi (id, name, bobot, position, is_active) VALUES ($1,$2,$3,$4,$5)",
    [m.id, m.name, m.bobot, m.position, true]
  );
}
export async function updateSkillMateri(env, id, fields) {
  const sets = [], vals = [];
  let i = 1;
  for (const [k, v] of Object.entries(fields)) { sets.push(`${k} = $${i++}`); vals.push(v); }
  vals.push(id);
  await env.db.query(`UPDATE skill_materi SET ${sets.join(", ")} WHERE id = $${i}`, vals);
}
export async function insertIndikator(env, x) {
  await env.db.query(
    "INSERT INTO skill_indikator (id, materi_id, text, is_critical, position, is_active) VALUES ($1,$2,$3,$4,$5,$6)",
    [x.id, x.materi_id, x.text, x.is_critical ?? false, x.position, true]
  );
}
export async function updateIndikator(env, id, fields) {
  const sets = [], vals = [];
  let i = 1;
  for (const [k, v] of Object.entries(fields)) { sets.push(`${k} = $${i++}`); vals.push(v); }
  vals.push(id);
  await env.db.query(`UPDATE skill_indikator SET ${sets.join(", ")} WHERE id = $${i}`, vals);
}
export async function insertKomponen(env, x) {
  await env.db.query(
    "INSERT INTO wawancara_komponen (id, text, position, is_active) VALUES ($1,$2,$3,$4)",
    [x.id, x.text, x.position, true]
  );
}
export async function updateKomponen(env, id, fields) {
  const sets = [], vals = [];
  let i = 1;
  for (const [k, v] of Object.entries(fields)) { sets.push(`${k} = $${i++}`); vals.push(v); }
  vals.push(id);
  await env.db.query(`UPDATE wawancara_komponen SET ${sets.join(", ")} WHERE id = $${i}`, vals);
}
export async function instrumentBobotSum(env) {
  const { rows } = await env.db.query(
    "SELECT COALESCE(SUM(bobot),0)::int AS total FROM skill_materi WHERE is_active"
  );
  return rows[0].total;
}

// ── SKOR ────────────────────────────────────────────────────────────────────
export async function upsertSkillScore(env, pesertaId, assessorId, indikatorId, score) {
  await env.db.query(
    `INSERT INTO skill_scores (id, peserta_id, assessor_id, indikator_id, score, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (peserta_id, assessor_id, indikator_id)
     DO UPDATE SET score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`,
    [uuid(), pesertaId, assessorId, indikatorId, score, T()]
  );
}
export async function upsertWawancaraScore(env, pesertaId, assessorId, komponenId, score) {
  await env.db.query(
    `INSERT INTO wawancara_scores (id, peserta_id, assessor_id, komponen_id, score, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (peserta_id, assessor_id, komponen_id)
     DO UPDATE SET score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`,
    [uuid(), pesertaId, assessorId, komponenId, score, T()]
  );
}
export async function getSkillScores(env, pesertaId, assessorId) {
  const conds = ["peserta_id = $1"]; const vals = [pesertaId];
  if (assessorId) { conds.push(`assessor_id = $2`); vals.push(assessorId); }
  const { rows } = await env.db.query(
    `SELECT * FROM skill_scores WHERE ${conds.join(" AND ")}`, vals
  );
  return rows;
}
export async function getWawancaraScores(env, pesertaId, assessorId) {
  const conds = ["peserta_id = $1"]; const vals = [pesertaId];
  if (assessorId) { conds.push(`assessor_id = $2`); vals.push(assessorId); }
  const { rows } = await env.db.query(
    `SELECT * FROM wawancara_scores WHERE ${conds.join(" AND ")}`, vals
  );
  return rows;
}

// ── META (catatan, rekomendasi, critical fail) ──────────────────────────────
export async function upsertMeta(env, pesertaId, assessorId, fields) {
  const { rows } = await env.db.query(
    `SELECT id FROM assessment_meta WHERE peserta_id = $1 AND assessor_id = $2`,
    [pesertaId, assessorId]
  );
  if (rows.length) {
    await env.db.query(
      `UPDATE assessment_meta SET catatan = $1, rekomendasi = $2, critical_fail = $3,
              critical_note = $4, updated_at = $5
        WHERE peserta_id = $6 AND assessor_id = $7`,
      [fields.catatan ?? null, fields.rekomendasi ?? null, fields.critical_fail ?? false,
       fields.critical_note ?? null, T(), pesertaId, assessorId]
    );
  } else {
    await env.db.query(
      `INSERT INTO assessment_meta (id, peserta_id, assessor_id, catatan, rekomendasi,
                                    critical_fail, critical_note, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [uuid(), pesertaId, assessorId, fields.catatan ?? null, fields.rekomendasi ?? null,
       fields.critical_fail ?? false, fields.critical_note ?? null, T()]
    );
  }
}
export async function listMetas(env, pesertaId) {
  const { rows } = await env.db.query(
    `SELECT m.*, u.full_name AS assessor_name, u.nip AS assessor_nip
       FROM assessment_meta m JOIN users u ON u.id = m.assessor_id
      WHERE m.peserta_id = $1 ORDER BY u.full_name`, [pesertaId]
  );
  return rows;
}

// ── HASIL ───────────────────────────────────────────────────────────────────
export async function getResult(env, pesertaId) {
  const { rows } = await env.db.query("SELECT * FROM results WHERE peserta_id = $1", [pesertaId]);
  return rows[0] || null;
}
export async function listResults(env) {
  const { rows } = await env.db.query(
    `SELECT r.*, p.full_name, p.reg_no, p.profesi, p.formasi, p.unit_penempatan, p.is_active AS peserta_active
       FROM results r JOIN peserta p ON p.id = r.peserta_id
      ORDER BY p.full_name`
  );
  return rows;
}
export async function ensureResultRow(env, pesertaId) {
  await env.db.query(
    `INSERT INTO results (peserta_id, status, updated_at) VALUES ($1,'pending',$2)
     ON CONFLICT (peserta_id) DO NOTHING`,
    [pesertaId, T()]
  );
}
export async function setResultStatus(env, pesertaId, status, extra = {}) {
  await env.db.query(
    `UPDATE results SET status = $1,
            snapshot = COALESCE($2, snapshot),
            locked_by = COALESCE($3, locked_by),
            locked_at = COALESCE($4, locked_at),
            updated_at = $5
      WHERE peserta_id = $6`,
    [status, extra.snapshot ?? null, extra.locked_by ?? null, extra.locked_at ?? null, T(), pesertaId]
  );
}
export async function clearLock(env, pesertaId) {
  await env.db.query(
    `UPDATE results SET status = 'final', snapshot = NULL, locked_by = NULL, locked_at = NULL, updated_at = $1
      WHERE peserta_id = $2`, [T(), pesertaId]
  );
}

// ── AUDIT ───────────────────────────────────────────────────────────────────
export async function writeAudit(env, entry) {
  await env.db.query(
    `INSERT INTO audit_log (id, actor_id, actor_name, action, entity, entity_id, details, ip, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [uuid(), entry.actor_id ?? null, entry.actor_name ?? "sistem", entry.action,
     entry.entity ?? null, entry.entity_id ?? null,
     entry.details ? JSON.stringify(entry.details) : null, entry.ip ?? null, T()]
  );
}
export async function listAudit(env, { action, actorId, limit = 200 } = {}) {
  const conds = [], vals = [];
  let i = 1;
  if (action) { conds.push(`action = $${i++}`); vals.push(action); }
  if (actorId) { conds.push(`actor_id = $${i++}`); vals.push(actorId); }
  const where = conds.length ? "WHERE " + conds.join(" AND ") : "";
  const { rows } = await env.db.query(
    `SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT $${i}`,
    [...vals, Math.min(Number(limit) || 200, 1000)]
  );
  return rows;
}

// ── PENANDATANGAN ───────────────────────────────────────────────────────────
export async function listSignatories(env, includeInactive = false) {
  const { rows } = await env.db.query(
    `SELECT id, name, nip, jabatan, role_label, (signature_image IS NOT NULL) AS has_signature,
            position, is_active FROM signatories ${includeInactive ? "" : "WHERE is_active"}
      ORDER BY position, name`
  );
  return rows;
}
export async function getSignatoriesFull(env) {
  const { rows } = await env.db.query(
    "SELECT * FROM signatories WHERE is_active ORDER BY position, name"
  );
  return rows;
}
export async function insertSignatory(env, s) {
  await env.db.query(
    `INSERT INTO signatories (id, name, nip, jabatan, role_label, signature_image, position, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [s.id, s.name, s.nip || null, s.jabatan, s.role_label || "Mengetahui",
     s.signature_image || null, s.position ?? 0, true]
  );
}
export async function updateSignatory(env, id, fields) {
  const sets = [], vals = [];
  let i = 1;
  for (const [k, v] of Object.entries(fields)) { sets.push(`${k} = $${i++}`); vals.push(v); }
  vals.push(id);
  await env.db.query(`UPDATE signatories SET ${sets.join(", ")} WHERE id = $${i}`, vals);
}

// ── DASHBOARD / REKAP ───────────────────────────────────────────────────────
export async function countPeserta(env, onlyActive = true) {
  const { rows } = await env.db.query(
    `SELECT COUNT(*)::int AS n FROM peserta ${onlyActive ? "WHERE is_active" : ""}`
  );
  return rows[0].n;
}
export async function recentAudit(env, limit = 10) {
  const { rows } = await env.db.query(
    "SELECT created_at, actor_name, action, entity, entity_id, details FROM audit_log ORDER BY created_at DESC LIMIT $1",
    [limit]
  );
  return rows;
}
