const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const workflow = require("./public/workflow.js");

const databasePath = process.env.DATABASE_PATH || path.join(__dirname, "data", "calendar.db");
fs.mkdirSync(path.dirname(databasePath), { recursive: true });

const db = new DatabaseSync(databasePath);

db.exec(`
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('REITORIA', 'CAMPUS', 'ADMIN', 'ASCOM', 'RELATOR')),
    campus TEXT,
    -- Relator: acesso temporário, até esta data (inclusive).
    access_until TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT NOT NULL,
    CHECK ((role = 'CAMPUS') = (campus IS NOT NULL))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE ON UPDATE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS academic_years (
    id TEXT PRIMARY KEY,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    base_published INTEGER NOT NULL DEFAULT 0,
    final_published INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT NOT NULL,
    CHECK (end_date > start_date)
  );

  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('REITORIA', 'CAMPUS')),
    course TEXT NOT NULL DEFAULT '',
    semester INTEGER CHECK (semester IN (1, 2)),
    affects_school_day INTEGER NOT NULL DEFAULT 0,
    campus TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (end_date >= start_date)
  );
  CREATE INDEX IF NOT EXISTS events_year ON events(year_id, start_date);

  CREATE TABLE IF NOT EXISTS campus_status (
    year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
    campus TEXT NOT NULL,
    -- Etapas em public/workflow.js.
    status TEXT NOT NULL,
    submitted_at TEXT,
    reason TEXT NOT NULL DEFAULT '',
    deadline TEXT,
    PRIMARY KEY (year_id, campus)
  );

  -- Relator de cada conselho (COEPE, COSUP) em cada ano letivo, com o prazo da análise.
  CREATE TABLE IF NOT EXISTS council_reviews (
    year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
    council TEXT NOT NULL CHECK (council IN ('COEPE', 'COSUP')),
    relator_email TEXT NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    deadline TEXT NOT NULL,
    sent_by TEXT NOT NULL,
    PRIMARY KEY (year_id, council)
  );

  -- Caixa de saída: um e-mail por destinatário a cada movimentação do fluxo.
  -- Fica "pendente" até haver um meio de envio configurado (ver notifications.js).
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    year_id TEXT,
    to_email TEXT NOT NULL,
    sector TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    deadline TEXT,
    status TEXT NOT NULL DEFAULT 'pendente',
    sent_at TEXT,
    error TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS status_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
    campus TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    changed_by TEXT NOT NULL,
    changed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Auditoria gravada só pelo servidor, com o usuário da sessão. Sem chave estrangeira,
  -- para o registro continuar existindo mesmo se o ano ou o usuário forem removidos.
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL DEFAULT (datetime('now')),
    user_email TEXT NOT NULL,
    year_id TEXT,
    action TEXT NOT NULL,
    old_value TEXT NOT NULL DEFAULT '-',
    new_value TEXT NOT NULL DEFAULT '-'
  );
`);

// Data de criação do banco: se mudar a cada deploy, o banco está sendo recriado (sem volume).
db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('created_at', datetime('now'))").run();

// Ajustes em bancos criados por versões anteriores.
if (!db.prepare("PRAGMA table_info(events)").all().some((column) => column.name === "swap_date")) {
  db.exec("ALTER TABLE events ADD COLUMN swap_date TEXT");
}
if (!db.prepare("PRAGMA table_info(events)").all().some((column) => column.name === "classes_of")) {
  db.exec("ALTER TABLE events ADD COLUMN classes_of INTEGER");
}
db.prepare("UPDATE events SET type = 'Feriado Estadual' WHERE type = 'Feriado Estadual/Local'").run();

// Recria uma tabela com outra definição, mantendo os dados (o SQLite não altera CHECK).
// select: expressões lidas da tabela antiga, na ordem de columns (padrão: as mesmas colunas).
function rebuildTable(name, createSql, columns, select = columns) {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN");
    db.exec(createSql.replace(`CREATE TABLE ${name} (`, `CREATE TABLE ${name}_new (`));
    db.exec(`INSERT INTO ${name}_new (${columns}) SELECT ${select} FROM ${name}`);
    db.exec(`DROP TABLE ${name}`);
    db.exec(`ALTER TABLE ${name}_new RENAME TO ${name}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}
const tableSql = (name) => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)?.sql || "";

// Perfis Ascom e Relator (com acesso até uma data).
if (!tableSql("users").includes("'RELATOR'")) {
  rebuildTable(
    "users",
    `CREATE TABLE users (
      email TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('REITORIA', 'CAMPUS', 'ADMIN', 'ASCOM', 'RELATOR')),
      campus TEXT,
      access_until TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT NOT NULL,
      CHECK ((role = 'CAMPUS') = (campus IS NOT NULL))
    )`,
    "email, role, campus, created_at, created_by",
  );
}

// Status do fluxo novo: sem a lista fixa antiga e com o prazo da etapa.
if (tableSql("campus_status").includes("CHECK (status IN")) {
  rebuildTable(
    "campus_status",
    `CREATE TABLE campus_status (
      year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
      campus TEXT NOT NULL,
      status TEXT NOT NULL,
      submitted_at TEXT,
      reason TEXT NOT NULL DEFAULT '',
      deadline TEXT,
      PRIMARY KEY (year_id, campus)
    )`,
    "year_id, campus, status, submitted_at, reason",
  );
  const rename = db.prepare("UPDATE campus_status SET status = ? WHERE status = ?");
  Object.entries(workflow.legacyStatuses).forEach(([old, current]) => rename.run(current, old));
  // Anos já publicados pelo fluxo antigo: todos os campi ficam publicados.
  db.prepare(`UPDATE campus_status SET status = '${workflow.statuses.PUBLISHED.label}' WHERE year_id IN (SELECT id FROM academic_years WHERE final_published = 1)`).run();
}

// O conselho superior do IFMS é o COSUP; a primeira versão do fluxo gravou "CONSUP".
const wrongCouncil = ["CON", "SUP"].join("");
if (tableSql("council_reviews").includes(`'${wrongCouncil}'`)) {
  rebuildTable(
    "council_reviews",
    `CREATE TABLE council_reviews (
      year_id TEXT NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
      council TEXT NOT NULL CHECK (council IN ('COEPE', 'COSUP')),
      relator_email TEXT NOT NULL,
      sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      deadline TEXT NOT NULL,
      sent_by TEXT NOT NULL,
      PRIMARY KEY (year_id, council)
    )`,
    "year_id, council, relator_email, sent_at, deadline, sent_by",
    `year_id, REPLACE(council, '${wrongCouncil}', 'COSUP'), relator_email, sent_at, deadline, sent_by`,
  );
  const fix = (table, column) => db.prepare(`UPDATE ${table} SET ${column} = REPLACE(${column}, ?, 'COSUP') WHERE ${column} LIKE ?`).run(wrongCouncil, `%${wrongCouncil}%`);
  fix("campus_status", "status");
  fix("campus_status", "reason");
  fix("status_history", "status");
  fix("notifications", "sector");
  fix("notifications", "subject");
  fix("notifications", "body");
  fix("audit", "action");
}

const userColumns = "email, role, campus, access_until AS accessUntil, created_at AS createdAt, created_by AS createdBy";

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function listUsers() {
  return db.prepare(`SELECT ${userColumns} FROM users ORDER BY email`).all();
}

function findUser(email) {
  return db.prepare(`SELECT ${userColumns} FROM users WHERE email = ?`).get(email);
}

function createUser({ email, role, campus, accessUntil = null }, createdBy) {
  db.prepare("INSERT INTO users (email, role, campus, access_until, created_by) VALUES (?, ?, ?, ?, ?)").run(email, role, campus, accessUntil, createdBy);
  return findUser(email);
}

// Relator: cria o acesso ou estende até a data indicada (nunca encurta).
function grantRelatorAccess(email, accessUntil, by) {
  const existing = findUser(email);
  if (!existing) return createUser({ email, role: "RELATOR", campus: null, accessUntil }, by);
  if (existing.role !== "RELATOR") return existing;
  if (!existing.accessUntil || existing.accessUntil < accessUntil) {
    db.prepare("UPDATE users SET access_until = ? WHERE email = ?").run(accessUntil, email);
  }
  return findUser(email);
}

function updateUser(originalEmail, { email, role, campus, accessUntil = null }) {
  db.prepare("UPDATE users SET email = ?, role = ?, campus = ?, access_until = ? WHERE email = ?").run(email, role, campus, role === "RELATOR" ? accessUntil : null, originalEmail);
  return findUser(email);
}

function deleteUser(email) {
  db.prepare("DELETE FROM users WHERE email = ?").run(email);
}

function countAdmins() {
  return db.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'ADMIN'").get().total;
}

// Só cadastra o administrador inicial enquanto o banco não tiver nenhum administrador,
// para que um administrador removido não volte ao reiniciar o servidor.
function ensureAdmin(email) {
  if (!email || countAdmins() > 0) return false;
  if (findUser(email)) {
    db.prepare("UPDATE users SET role = 'ADMIN', campus = NULL WHERE email = ?").run(email);
  } else {
    createUser({ email, role: "ADMIN", campus: null }, "sistema");
  }
  return true;
}

function createSession(email, maxAgeSeconds) {
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
  db.prepare("INSERT INTO sessions (token_hash, email, expires_at) VALUES (?, ?, ?)").run(
    hashToken(token),
    email,
    Date.now() + maxAgeSeconds * 1000,
  );
  return token;
}

function findSessionUser(token) {
  return db
    .prepare(
      `SELECT u.email, u.role, u.campus, u.access_until AS accessUntil FROM sessions s
       JOIN users u ON u.email = s.email
       WHERE s.token_hash = ? AND s.expires_at > ?
         AND (u.role != 'RELATOR' OR u.access_until >= ?)`,
    )
    .get(hashToken(token), Date.now(), today());
}

function deleteSession(token) {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

// Executa várias escritas como uma só: ou todas são gravadas, ou nenhuma.
// Pode ser chamada dentro de outra transação; aí só a mais externa confirma.
let transactionDepth = 0;
function transaction(work) {
  if (transactionDepth > 0) return work();
  db.exec("BEGIN");
  transactionDepth += 1;
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    transactionDepth -= 1;
  }
}

const yearColumns = `id, start_date AS start, end_date AS end, base_published AS basePublished,
  final_published AS finalPublished, created_at AS createdAt, created_by AS createdBy`;
const eventColumns = `id, type, title, start_date AS start, end_date AS end, scope, course, semester,
  affects_school_day AS affectsSchoolDay, campus, swap_date AS swapDate, classes_of AS classesOf, updated_by AS updatedBy, updated_at AS updatedAt`;

function toYear(row) {
  return row && { ...row, basePublished: Boolean(row.basePublished), finalPublished: Boolean(row.finalPublished) };
}

function toEvent(row) {
  return row && { ...row, affectsSchoolDay: Boolean(row.affectsSchoolDay), swapDate: row.swapDate || null, classesOf: row.classesOf || null };
}

function listYears() {
  return db.prepare(`SELECT ${yearColumns} FROM academic_years ORDER BY start_date DESC`).all().map(toYear);
}

function getYear(id) {
  return toYear(db.prepare(`SELECT ${yearColumns} FROM academic_years WHERE id = ?`).get(id));
}

function insertEventRow(yearId, event, by) {
  db.prepare(
    `INSERT INTO events (id, year_id, type, title, start_date, end_date, scope, course, semester, affects_school_day, campus, swap_date, classes_of, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.id || crypto.randomUUID(),
    yearId,
    event.type,
    event.title,
    event.start,
    event.end,
    event.scope,
    event.course || "",
    event.semester ?? null,
    event.affectsSchoolDay ? 1 : 0,
    event.campus || "",
    event.swapDate || null,
    event.classesOf || null,
    by,
    by,
  );
}

function createYear({ start, end }, events, campuses, by) {
  return transaction(() => {
    db.prepare("INSERT INTO academic_years (id, start_date, end_date, created_by) VALUES (?, ?, ?, ?)").run(start, start, end, by);
    const statement = db.prepare("INSERT INTO campus_status (year_id, campus, status) VALUES (?, ?, 'Em edição')");
    campuses.forEach((campus) => statement.run(start, campus));
    events.forEach((event) => insertEventRow(start, { ...event, id: crypto.randomUUID() }, by));
    return getYear(start);
  });
}

function updateYearPeriod(id, { start, end }) {
  db.prepare("UPDATE academic_years SET start_date = ?, end_date = ? WHERE id = ?").run(start, end, id);
  return getYear(id);
}

// Remove o ano com eventos, status e histórico (ON DELETE CASCADE). A auditoria é mantida.
function deleteYear(id) {
  db.prepare("DELETE FROM academic_years WHERE id = ?").run(id);
}

function setYearFlags(id, { basePublished, finalPublished }) {
  if (basePublished !== undefined) db.prepare("UPDATE academic_years SET base_published = ? WHERE id = ?").run(basePublished ? 1 : 0, id);
  if (finalPublished !== undefined) db.prepare("UPDATE academic_years SET final_published = ? WHERE id = ?").run(finalPublished ? 1 : 0, id);
  return getYear(id);
}

function listEvents(yearId) {
  return db.prepare(`SELECT ${eventColumns} FROM events WHERE year_id = ? ORDER BY start_date, title`).all(yearId).map(toEvent);
}

function getEvent(yearId, id) {
  return toEvent(db.prepare(`SELECT ${eventColumns} FROM events WHERE year_id = ? AND id = ?`).get(yearId, id));
}

function createEvent(yearId, event, by) {
  const id = crypto.randomUUID();
  insertEventRow(yearId, { ...event, id }, by);
  return getEvent(yearId, id);
}

function updateEvent(yearId, id, event, by) {
  db.prepare(
    `UPDATE events SET type = ?, title = ?, start_date = ?, end_date = ?, scope = ?, course = ?, semester = ?,
       affects_school_day = ?, campus = ?, swap_date = ?, classes_of = ?, updated_by = ?, updated_at = datetime('now')
     WHERE year_id = ? AND id = ?`,
  ).run(event.type, event.title, event.start, event.end, event.scope, event.course || "", event.semester ?? null, event.affectsSchoolDay ? 1 : 0, event.campus || "", event.swapDate || null, event.classesOf || null, by, yearId, id);
  return getEvent(yearId, id);
}

function deleteEvent(yearId, id) {
  db.prepare("DELETE FROM events WHERE year_id = ? AND id = ?").run(yearId, id);
}

function getCampusStatuses(yearId) {
  const statuses = {};
  db.prepare("SELECT campus, status, submitted_at AS submittedAt, reason, deadline FROM campus_status WHERE year_id = ?")
    .all(yearId)
    .forEach((row) => (statuses[row.campus] = { status: row.status, submittedAt: row.submittedAt || "", reason: row.reason, deadline: row.deadline || null, history: [] }));
  db.prepare("SELECT campus, status, reason, changed_by AS by, changed_at AS at FROM status_history WHERE year_id = ? ORDER BY id")
    .all(yearId)
    .forEach((row) => statuses[row.campus]?.history.push({ status: row.status, reason: row.reason, by: row.by, at: row.at }));
  return statuses;
}

// deadline: prazo da nova etapa (data ou null). submitted: é uma entrega do campus
// (envio à Reitoria ou reenvio ao relator), que atualiza o "Enviado em".
function setCampusStatus(yearId, campus, { status, reason = "", deadline = null, submitted = false }, by) {
  transaction(() => {
    const submittedAt = submitted ? "datetime('now')" : "submitted_at";
    db.prepare(`UPDATE campus_status SET status = ?, reason = ?, deadline = ?, submitted_at = ${submittedAt} WHERE year_id = ? AND campus = ?`).run(status, reason, deadline, yearId, campus);
    db.prepare("INSERT INTO status_history (year_id, campus, status, reason, changed_by) VALUES (?, ?, ?, ?, ?)").run(yearId, campus, status, reason, by);
  });
}

function getCouncilReviews(yearId) {
  const reviews = {};
  db.prepare("SELECT council, relator_email AS relatorEmail, sent_at AS sentAt, deadline, sent_by AS sentBy FROM council_reviews WHERE year_id = ?")
    .all(yearId)
    .forEach((row) => (reviews[row.council] = row));
  return reviews;
}

function setCouncilReview(yearId, council, { relatorEmail, deadline }, by) {
  db.prepare(
    `INSERT INTO council_reviews (year_id, council, relator_email, deadline, sent_by) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (year_id, council) DO UPDATE SET relator_email = excluded.relator_email, deadline = excluded.deadline,
       sent_by = excluded.sent_by, sent_at = datetime('now')`,
  ).run(yearId, council, relatorEmail, deadline, by);
}

function extendCouncilReview(yearId, council, deadline) {
  db.prepare("UPDATE council_reviews SET deadline = ? WHERE year_id = ? AND council = ?").run(deadline, yearId, council);
}

// Anos em que o e-mail é relator de algum conselho.
function relatorYearIds(email) {
  return db.prepare("SELECT DISTINCT year_id AS id FROM council_reviews WHERE relator_email = ?").all(email).map((row) => row.id);
}

function addNotification({ yearId = null, to, sector, subject, body, deadline = null }) {
  db.prepare("INSERT INTO notifications (year_id, to_email, sector, subject, body, deadline) VALUES (?, ?, ?, ?, ?, ?)").run(yearId, to, sector, subject, body, deadline);
}

function listNotifications({ status = null, limit = 300 } = {}) {
  const where = status ? "WHERE status = ?" : "";
  const args = status ? [status, limit] : [limit];
  return db
    .prepare(
      `SELECT id, created_at AS createdAt, year_id AS yearId, to_email AS "to", sector, subject, body, deadline, status, sent_at AS sentAt, error
       FROM notifications ${where} ORDER BY id DESC LIMIT ?`,
    )
    .all(...args);
}

function markNotification(id, { status, error = "" }) {
  db.prepare(`UPDATE notifications SET status = ?, error = ?, sent_at = CASE WHEN ? = 'enviado' THEN datetime('now') ELSE sent_at END WHERE id = ?`).run(status, error, status, id);
}

// Data de hoje (AAAA-MM-DD) no fuso do servidor; prazos são datas, sem hora.
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function addAudit({ user, yearId = null, action, oldValue = "-", newValue = "-" }) {
  db.prepare("INSERT INTO audit (user_email, year_id, action, old_value, new_value) VALUES (?, ?, ?, ?, ?)").run(user, yearId, action, String(oldValue), String(newValue));
}

function listAudit(limit = 500) {
  return db
    .prepare(
      `SELECT a.at, a.user_email AS user, a.action, a.old_value AS oldValue, a.new_value AS newValue,
         y.start_date AS yearStart, y.end_date AS yearEnd
       FROM audit a LEFT JOIN academic_years y ON y.id = a.year_id
       ORDER BY a.id DESC LIMIT ?`,
    )
    .all(limit);
}

function databaseInfo() {
  const count = (table) => db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total;
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(databasePath).size;
  } catch {
    // arquivo ainda não gravado
  }
  return {
    path: path.resolve(databasePath),
    sizeBytes,
    createdAt: db.prepare("SELECT value FROM meta WHERE key = 'created_at'").get()?.value || null,
    counts: { users: count("users"), years: count("academic_years"), events: count("events"), audit: count("audit") },
  };
}

// Apaga registros de auditoria mais antigos que o prazo definido (em dias). 0 mantém tudo.
function purgeAudit(days) {
  if (!days || days <= 0) return 0;
  return Number(db.prepare("DELETE FROM audit WHERE at < datetime('now', ?)").run(`-${Math.floor(days)} days`).changes);
}

// Cópia consistente do banco num arquivo novo, mesmo com o sistema em uso.
function backupTo(file) {
  db.prepare("VACUUM INTO ?").run(file);
}

module.exports = {
  databasePath,
  databaseInfo,
  backupTo,
  purgeAudit,
  transaction,
  listYears,
  getYear,
  createYear,
  updateYearPeriod,
  deleteYear,
  setYearFlags,
  listEvents,
  getEvent,
  createEvent,
  updateEvent,
  deleteEvent,
  getCampusStatuses,
  setCampusStatus,
  getCouncilReviews,
  setCouncilReview,
  extendCouncilReview,
  relatorYearIds,
  grantRelatorAccess,
  addNotification,
  listNotifications,
  markNotification,
  today,
  addAudit,
  listAudit,
  listUsers,
  findUser,
  createUser,
  updateUser,
  deleteUser,
  countAdmins,
  ensureAdmin,
  createSession,
  findSessionUser,
  deleteSession,
};
