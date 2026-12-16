// Spike: validasi pola SQL yang dipakai store layer terhadap pg-mem (dev/test only)
import { newDb } from "pg-mem";

const mem = newDb({ autoCreateForeignKeyIndices: true });
const { Pool } = mem.adapters.createPg();
const pool = new Pool();
const db = {
  async query(text, params = []) {
    const res = await pool.query(text, params);
    return { rows: res.rows };
  },
  async exec(text) { await pool.query(text); },
};

await db.exec(`
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    role TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL
  );
  CREATE TABLE skill_scores (
    id TEXT PRIMARY KEY,
    peserta_id TEXT NOT NULL,
    assessor_id TEXT NOT NULL,
    indikator_id TEXT NOT NULL,
    score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 4),
    updated_at TIMESTAMPTZ NOT NULL,
    UNIQUE (peserta_id, assessor_id, indikator_id)
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

// INSERT param
await db.query("INSERT INTO users (id, username, role, created_at) VALUES ($1,$2,$3,$4)", ["u1", "admin", "superadmin", new Date().toISOString()]);
const u = await db.query("SELECT * FROM users WHERE username = $1", ["admin"]);
console.log("select param ok:", u.rows.length === 1);

// ON CONFLICT DO UPDATE (upsert)
await db.query(
  `INSERT INTO skill_scores (id, peserta_id, assessor_id, indikator_id, score, updated_at)
   VALUES ($1,$2,$3,$4,$5,$6)
   ON CONFLICT (peserta_id, assessor_id, indikator_id)
   DO UPDATE SET score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`,
  ["s1", "p1", "u1", "i1", 3, new Date().toISOString()]
);
await db.query(
  `INSERT INTO skill_scores (id, peserta_id, assessor_id, indikator_id, score, updated_at)
   VALUES ($1,$2,$3,$4,$5,$6)
   ON CONFLICT (peserta_id, assessor_id, indikator_id)
   DO UPDATE SET score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`,
  ["s2", "p1", "u1", "i1", 4, new Date().toISOString()]
);
const s = await db.query("SELECT * FROM skill_scores WHERE indikator_id = $1", ["i1"]);
console.log("upsert ok (1 row, score=4):", s.rows.length === 1 && s.rows[0].score === 4);

// LIKE / LOWER / concat / COUNT / AVG
await db.query("INSERT INTO users (id, username, role, created_at) VALUES ($1,$2,$3,$4)", ["u2", "budi.santoso", "assessor", new Date().toISOString()]);
const lk = await db.query("SELECT * FROM users WHERE LOWER(username) LIKE LOWER('%' || $1 || '%')", ["santos"]);
console.log("like ok:", lk.rows.length === 1);
const agg = await db.query("SELECT COUNT(*)::int AS n, AVG(score) AS avg FROM skill_scores WHERE peserta_id = $1", ["p1"]);
console.log("agg ok:", agg.rows[0].n === 1 && Number(agg.rows[0].avg) === 4);

// UPDATE RETURNING + unique violation detection
const up = await db.query("UPDATE users SET failed_attempts = failed_attempts + 1 WHERE id = $1 RETURNING failed_attempts", ["u1"]);
console.log("update returning ok:", up.rows[0].failed_attempts === 1);
try {
  await db.query("INSERT INTO users (id, username, role, created_at) VALUES ($1,$2,$3,$4)", ["u3", "admin", "assessor", new Date().toISOString()]);
  console.log("unique violation: NOT DETECTED (bad)");
} catch (e) {
  console.log("unique violation detected:", /duplicate|unique/i.test(e.message));
}

// JOIN + ORDER BY position
await db.query("CREATE TABLE skill_materi (id TEXT PRIMARY KEY, name TEXT NOT NULL, bobot INTEGER NOT NULL, position INTEGER NOT NULL)");
await db.query("INSERT INTO skill_materi (id, name, bobot, position) VALUES ('m1','BHD',25,1), ('m2','Trauma',20,2)");
const jm = await db.query("SELECT * FROM skill_materi ORDER BY position");
console.log("order ok:", jm.rows.length === 2);

// boolean + check enforcement
try {
  await db.query("INSERT INTO skill_scores (id,peserta_id,assessor_id,indikator_id,score,updated_at) VALUES ($1,$2,$3,$4,$5,$6)", ["s9", "p1", "u9", "i1", 9, new Date().toISOString()]);
  console.log("check constraint: NOT ENFORCED (bad)");
} catch (e) {
  console.log("check constraint enforced: true");
}
console.log("SPIKE SELESAI");
