// Banco criado por uma versão anterior (fluxo antigo): ao abrir, perfis, status e
// prazos passam para o fluxo novo sem perder dados nem sessões.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calendario-ifms-migracao-"));
const file = path.join(dir, "antigo.db");

const old = new DatabaseSync(file);
old.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE users (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('REITORIA', 'CAMPUS', 'ADMIN')),
    campus TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT NOT NULL,
    CHECK ((role = 'CAMPUS') = (campus IS NOT NULL))
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE ON UPDATE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE academic_years (
    id TEXT PRIMARY KEY, start_date TEXT NOT NULL, end_date TEXT NOT NULL,
    base_published INTEGER NOT NULL DEFAULT 0, final_published INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), created_by TEXT NOT NULL
  );
  CREATE TABLE campus_status (
    year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
    campus TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('Em edição', 'Pendente', 'Aprovado', 'Rejeitado')),
    submitted_at TEXT,
    reason TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (year_id, campus)
  );
  INSERT INTO users (email, role, campus, created_by) VALUES ('admin@ifms.edu.br', 'ADMIN', NULL, 'sistema'), ('coxim@ifms.edu.br', 'CAMPUS', 'Coxim', 'admin');
  INSERT INTO sessions VALUES ('hash', 'coxim@ifms.edu.br', 9999999999999);
  INSERT INTO academic_years (id, start_date, end_date, base_published, created_by) VALUES ('2027-02-01', '2027-02-01', '2028-01-31', 1, 'x');
  INSERT INTO academic_years (id, start_date, end_date, base_published, final_published, created_by) VALUES ('2026-02-02', '2026-02-02', '2027-01-29', 1, 1, 'x');
  INSERT INTO campus_status VALUES ('2027-02-01', 'Coxim', 'Pendente', '2027-01-10', ''), ('2027-02-01', 'Dourados', 'Rejeitado', NULL, 'Conferir'),
    ('2027-02-01', 'Jardim', 'Aprovado', NULL, ''), ('2027-02-01', 'Naviraí', 'Em edição', NULL, ''), ('2026-02-02', 'Coxim', 'Aprovado', NULL, '');
`);
old.close();

process.env.DATABASE_PATH = file;
const db = require("../db");

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("status antigos viram etapas do fluxo novo; ano publicado fica publicado", () => {
  const statuses = db.getCampusStatuses("2027-02-01");
  assert.equal(statuses.Coxim.status, "Em análise na Reitoria");
  assert.equal(statuses.Coxim.submittedAt, "2027-01-10", "mantém a data de envio");
  assert.equal(statuses.Dourados.status, "Devolvido pela Reitoria");
  assert.equal(statuses.Dourados.reason, "Conferir");
  assert.equal(statuses.Jardim.status, "Em análise na Reitoria");
  assert.equal(statuses["Naviraí"].status, "Em edição");
  assert.equal(db.getCampusStatuses("2026-02-02").Coxim.status, "Publicado");
});

test("usuários e sessões continuam; perfis novos podem ser cadastrados", () => {
  assert.equal(db.findUser("coxim@ifms.edu.br").campus, "Coxim");
  assert.equal(db.listUsers().length, 2);
  db.createUser({ email: "ascom@ifms.edu.br", role: "ASCOM", campus: null }, "admin");
  db.grantRelatorAccess("relator@ifms.edu.br", "2099-12-31", "reitoria");
  assert.equal(db.findUser("relator@ifms.edu.br").accessUntil, "2099-12-31");
  const handle = new DatabaseSync(file);
  assert.equal(handle.prepare("SELECT COUNT(*) AS total FROM sessions").get().total, 1, "sessão aberta não se perde");
  assert.deepEqual(handle.prepare("PRAGMA foreign_key_check").all(), []);
  handle.close();
});

test("conselho gravado como CONSUP passa a COSUP", () => {
  const wrong = ["CON", "SUP"].join("");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "calendario-ifms-cosup-"));
  const copy = path.join(base, "cosup.db");
  // Banco já no fluxo novo, mas com o nome antigo do conselho.
  const handle = new DatabaseSync(file);
  handle.exec(`VACUUM INTO '${copy}'`);
  handle.close();
  const older = new DatabaseSync(copy);
  older.exec(`
    DROP TABLE council_reviews;
    CREATE TABLE council_reviews (
      year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
      council TEXT NOT NULL CHECK (council IN ('COEPE', '${wrong}')),
      relator_email TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      deadline TEXT NOT NULL, sent_by TEXT NOT NULL, PRIMARY KEY (year_id, council)
    );
    INSERT INTO council_reviews (year_id, council, relator_email, deadline, sent_by) VALUES ('2027-02-01', '${wrong}', 'relator@ifms.edu.br', '2099-12-31', 'x');
    UPDATE campus_status SET status = 'Com o relator do ${wrong}' WHERE campus = 'Coxim' AND year_id = '2027-02-01';
  `);
  older.close();
  const { execFileSync } = require("node:child_process");
  const script = `const db = require(${JSON.stringify(path.join(__dirname, "..", "db.js"))});
    console.log(JSON.stringify({ reviews: db.getCouncilReviews("2027-02-01"), status: db.getCampusStatuses("2027-02-01").Coxim.status }));`;
  const output = execFileSync(process.execPath, ["-e", script], { env: { ...process.env, DATABASE_PATH: copy }, stdio: ["ignore", "pipe", "ignore"] }).toString();
  const result = JSON.parse(output.trim().split("\n").pop());
  assert.deepEqual(Object.keys(result.reviews), ["COSUP"]);
  assert.equal(result.reviews.COSUP.relatorEmail, "relator@ifms.edu.br");
  assert.equal(result.status, "Com o relator do COSUP");
  fs.rmSync(base, { recursive: true, force: true });
});
