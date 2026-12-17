// Testa as regras da API com um servidor real e um banco temporário.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const rules = require("../public/rules.js");

const port = 3200 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "calendario-ifms-test-"));
let server;

test.before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: path.join(dataDir, "test.db"),
      DEV_LOGIN: "1",
      NODE_ENV: "test",
      ADMIN_EMAIL: "admin@ifms.edu.br",
      GOOGLE_CLIENT_ID: "teste",
      COOKIE_SECURE: "0",
    },
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      if ((await fetch(`${base}/health`)).ok) return;
    } catch {
      // servidor ainda subindo
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("O servidor de teste não subiu.");
});

test.after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function login(email) {
  const response = await fetch(`${base}/api/auth/dev`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  assert.equal(response.status, 200, `login de ${email}`);
  const cookie = response.headers.get("set-cookie").split(";")[0];
  return async (method, url, body) => {
    const result = await fetch(base + url, {
      method,
      headers: { "Content-Type": "application/json", cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: result.status, data: await result.json().catch(() => ({})) };
  };
}

function endFor(course, start) {
  const allowed = rules.courseRules[course].allowedWeekdays;
  let date = start;
  let count = 0;
  for (;;) {
    if (allowed.includes(rules.weekday(date))) count += 1;
    if (count === 100) return date;
    date = rules.addDays(date, 1);
  }
}

const Y = "/api/years/2027-02-01";
const as = {};

test("prepara usuários", async () => {
  as.admin = await login("admin@ifms.edu.br");
  for (const [email, role, campus] of [
    ["reitoria@ifms.edu.br", "REITORIA"],
    ["coxim@ifms.edu.br", "CAMPUS", "Coxim"],
    ["dourados@ifms.edu.br", "CAMPUS", "Dourados"],
  ]) {
    assert.equal((await as.admin("POST", "/api/users", { email, role, campus })).status, 201);
  }
  as.reitoria = await login("reitoria@ifms.edu.br");
  as.coxim = await login("coxim@ifms.edu.br");
  as.dourados = await login("dourados@ifms.edu.br");
  assert.equal((await fetch(`${base}/api/auth/dev`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"email":"fulano@ifms.edu.br"}' })).status, 403);
});

test("ano letivo: só a Reitoria cria, sem sobreposição", async () => {
  assert.equal((await as.coxim("POST", "/api/years", { start: "2027-02-01", end: "2028-01-31" })).status, 403);
  assert.equal((await as.reitoria("POST", "/api/years", { start: "2027-02-01", end: "2028-01-31" })).status, 201);
  assert.equal((await as.reitoria("POST", "/api/years", { start: "2027-06-01", end: "2028-05-31" })).status, 409);
});

test("base: eventos de início e fim chegam a 100 dias", async () => {
  const starts = { Técnico: ["2027-02-08", "2027-08-02"], Graduação: ["2027-02-15", "2027-08-09"] };
  for (const [course, list] of Object.entries(starts)) {
    for (const [index, start] of list.entries()) {
      const type = rules.courseRules[course].boundaryType;
      const semester = index + 1;
      assert.equal((await as.reitoria("POST", `${Y}/events`, { type, title: `Início ${course} ${semester}`, start, end: start, course, semester })).status, 200);
      const end = endFor(course, start);
      assert.equal((await as.reitoria("POST", `${Y}/events`, { type, title: `Fim ${course} ${semester}`, start: end, end, course, semester })).status, 200);
    }
  }
  const { data } = await as.reitoria("GET", Y);
  assert.equal(rules.meetsSchoolDayRules(data.year.events), true);
});

test("período do ano: corrige antes de publicar e não deixa eventos de fora", async () => {
  assert.equal((await as.coxim("PUT", Y, { start: "2027-02-01", end: "2028-01-30" })).status, 403);
  const tooShort = await as.reitoria("PUT", Y, { start: "2027-03-01", end: "2028-01-31" });
  assert.equal(tooShort.status, 409, "eventos de fevereiro ficariam de fora");
  const ok = await as.reitoria("PUT", Y, { start: "2027-02-01", end: "2028-01-30" });
  assert.equal(ok.data.year.calendar.end, "2028-01-30");
});

test("campus não inclui antes da base publicada", async () => {
  const response = await as.coxim("POST", `${Y}/events`, { type: "Recesso", title: "x", start: "2027-03-01", end: "2027-03-01" });
  assert.equal(response.status, 409);
});

test("base publicada não pode mais ser alterada, nem pelo Administrador", async () => {
  assert.equal((await as.coxim("POST", `${Y}/publish-base`, {})).status, 403);
  assert.equal((await as.reitoria("POST", `${Y}/publish-base`, {})).status, 200);
  const baseEvent = (await as.reitoria("GET", Y)).data.year.events[0];
  assert.equal((await as.reitoria("PUT", `${Y}/events/${baseEvent.id}`, { ...baseEvent, title: "alterado" })).status, 409);
  assert.equal((await as.reitoria("POST", `${Y}/events`, { type: "Feriado Nacional", title: "x", start: "2027-04-21", end: "2027-04-21" })).status, 409);
  assert.equal((await as.admin("DELETE", `${Y}/events/${baseEvent.id}`, {})).status, 409);
  assert.equal((await as.reitoria("PUT", Y, { start: "2027-02-01", end: "2028-01-31" })).status, 409, "período travado");
});

test("feriado municipal: Reitoria inclui para um campus; outros tipos não", async () => {
  const ok = await as.reitoria("POST", `${Y}/events`, { type: "Feriado Municipal", title: "Aniversário de Dourados", start: "2027-04-13", end: "2027-04-13", campus: "Dourados" });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.reopened, [], "Dourados ainda está em edição");
  assert.equal((await as.reitoria("POST", `${Y}/events`, { type: "Recesso", title: "x", start: "2027-03-01", end: "2027-03-01", campus: "Coxim" })).status, 403);
});

test("campus: só o próprio campus, e o servidor esconde os outros", async () => {
  const created = await as.coxim("POST", `${Y}/events`, { type: "Feriado Municipal", title: "Aniversário de Coxim", start: "2027-04-12", end: "2027-04-12", campus: "Dourados" });
  assert.equal(created.status, 200);
  const holiday = created.data.year.events.find((event) => event.title === "Aniversário de Coxim");
  assert.equal(holiday.campus, "Coxim", "o campus informado é ignorado");
  assert.equal(created.data.year.events.some((event) => event.campus === "Dourados"), false);
  assert.deepEqual(Object.keys(created.data.year.campusStatus), ["Coxim"]);
  const douradosEvent = (await as.reitoria("GET", Y)).data.year.events.find((event) => event.campus === "Dourados");
  assert.equal((await as.coxim("DELETE", `${Y}/events/${douradosEvent.id}`, {})).status, 404);
  assert.equal((await as.coxim("POST", `${Y}/campus/Dourados/submit`, {})).status, 403);
  const blocked = await as.coxim("POST", `${Y}/campus/Coxim/submit`, {});
  assert.equal(blocked.status, 409, "o feriado tirou um dia letivo");
  assert.equal((await as.coxim("DELETE", `${Y}/events/${holiday.id}`, {})).status, 200);
});

test("troca de dia letivo exige o dia de reposição e mantém o total", async () => {
  const missing = await as.coxim("POST", `${Y}/events`, { type: "Troca de Dia Letivo", title: "Troca", start: "2027-03-02", end: "2027-03-02" });
  assert.equal(missing.status, 400);
  const same = await as.coxim("POST", `${Y}/events`, { type: "Troca de Dia Letivo", title: "Troca", start: "2027-03-02", swapDate: "2027-03-02" });
  assert.equal(same.status, 400);
  // Só para o Técnico: na Graduação o sábado já é letivo, e a troca tiraria um dia.
  const ok = await as.coxim("POST", `${Y}/events`, { type: "Troca de Dia Letivo", title: "Troca", start: "2027-03-02", end: "2027-03-10", swapDate: "2027-03-06", course: "Técnico" });
  assert.equal(ok.status, 200);
  const swap = ok.data.year.events.find((event) => event.type === "Troca de Dia Letivo");
  assert.equal(swap.end, "2027-03-02", "a troca é de um dia só");
  assert.equal(swap.swapDate, "2027-03-06");
  const counted = rules.countCourseSchoolDays(rules.eventsForCampus(ok.data.year.events, "Coxim"), "Técnico", 1);
  assert.equal(counted.total, 100);
  assert.equal(counted.dates.has("2027-03-02"), false);
  const graduacao = rules.countCourseSchoolDays(rules.eventsForCampus(ok.data.year.events, "Coxim"), "Graduação", 1);
  assert.equal(graduacao.total, 100, "troca só do Técnico não afeta a Graduação");
});

const plusDays = (isoDate, days) => rules.addDays(isoDate, days);
const each = async (statuses, work) => {
  for (const campus of Object.keys(statuses)) await work(campus, encodeURIComponent(campus));
};

test("base publicada dá 30 dias para os campi montarem o calendário", async () => {
  const { data } = await as.reitoria("GET", Y);
  assert.equal(data.year.campusStatus.Dourados.status, "Em edição");
  assert.equal(data.year.campusStatus.Dourados.deadline, plusDays(data.year.today, 30));
});

test("campus envia à Reitoria, que pode devolver com motivo", async () => {
  const sent = await as.coxim("POST", `${Y}/campus/Coxim/submit`, {});
  assert.equal(sent.data.year.campusStatus.Coxim.status, "Em análise na Reitoria");
  assert.equal(sent.data.year.campusStatus.Coxim.deadline, null, "a Reitoria não tem prazo");
  assert.equal((await as.coxim("POST", `${Y}/events`, { type: "Recesso", title: "x", start: "2027-03-01", end: "2027-03-01" })).status, 409);
  assert.equal((await as.coxim("POST", `${Y}/campus/Coxim/review`, { action: "return", reason: "x" })).status, 403);
  assert.equal((await as.reitoria("POST", `${Y}/campus/Coxim/review`, { action: "return", reason: " " })).status, 400);
  const returned = await as.reitoria("POST", `${Y}/campus/Coxim/review`, { action: "return", reason: "Conferir o recesso." });
  const status = returned.data.year.campusStatus.Coxim;
  assert.equal(status.status, "Devolvido pela Reitoria");
  assert.equal(status.deadline, plusDays(returned.data.year.today, 5), "5 dias para corrigir");
  assert.equal((await as.coxim("GET", Y)).data.year.campusStatus.Coxim.reason, "Conferir o recesso.");
  assert.equal((await as.coxim("POST", `${Y}/campus/Coxim/submit`, {})).data.year.campusStatus.Coxim.status, "Em análise na Reitoria");
});

test("Reitoria mexe no calendário em análise: ele volta ao campus", async () => {
  const response = await as.reitoria("POST", `${Y}/events`, { type: "Feriado Municipal", title: "Feriado novo", start: "2027-05-04", end: "2027-05-04", campus: "Coxim" });
  assert.equal(response.status, 200);
  assert.deepEqual(response.data.reopened, ["Coxim"]);
  const status = response.data.year.campusStatus.Coxim;
  assert.equal(status.status, "Devolvido pela Reitoria");
  assert.match(status.reason, /Devolvido automaticamente/);
  const holiday = response.data.year.events.find((event) => event.title === "Feriado novo");
  assert.equal((await as.coxim("DELETE", `${Y}/events/${holiday.id}`, {})).status, 200, "o campus volta a poder editar");
});

test("COEPE: Reitoria envia todos os campi; relator tem acesso temporário e pede correção direto ao campus", async () => {
  const send = (body) => as.reitoria("POST", `${Y}/council/COEPE/send`, body);
  assert.equal((await send({ relatorEmail: "relator.coepe@ifms.edu.br" })).status, 409, "ainda há campi sem enviar");
  const douradosEvent = (await as.reitoria("GET", Y)).data.year.events.find((event) => event.campus === "Dourados");
  await as.reitoria("DELETE", `${Y}/events/${douradosEvent.id}`, {});
  const statuses = (await as.admin("GET", Y)).data.year.campusStatus;
  await each(statuses, async (campus, path) => {
    if (statuses[campus].status !== "Em análise na Reitoria") assert.equal((await as.admin("POST", `${Y}/campus/${path}/submit`, {})).status, 200, `envio de ${campus}`);
  });
  assert.equal((await as.coxim("POST", `${Y}/council/COEPE/send`, { relatorEmail: "relator.coepe@ifms.edu.br" })).status, 403);
  assert.equal((await send({ relatorEmail: "relator@gmail.com" })).status, 400);
  assert.equal((await send({ relatorEmail: "coxim@ifms.edu.br" })).status, 409, "e-mail com outro perfil");
  const sent = await send({ relatorEmail: "relator.coepe@ifms.edu.br" });
  assert.equal(sent.status, 200);
  const deadline = plusDays(sent.data.year.today, 15);
  assert.equal(sent.data.year.councils.COEPE.relatorEmail, "relator.coepe@ifms.edu.br");
  assert.equal(sent.data.year.councils.COEPE.deadline, deadline);
  assert.ok(Object.values(sent.data.year.campusStatus).every((item) => item.status === "Com o relator do COEPE" && item.deadline === deadline));

  as.coepe = await login("relator.coepe@ifms.edu.br");
  assert.deepEqual((await as.coepe("GET", "/api/years")).data.map((year) => year.id), ["2027-02-01"], "o relator vê só o ano indicado");
  assert.equal((await as.coepe("GET", "/api/years/2028-02-01")).status, 404);
  assert.equal(Object.keys((await as.coepe("GET", Y)).data.year.campusStatus).length > 2, true, "vê todos os campi");
  assert.equal((await as.coepe("POST", `${Y}/events`, { type: "Feriado Municipal", title: "x", start: "2027-03-01", end: "2027-03-01", campus: "Coxim" })).status, 403);
  assert.equal((await as.coepe("POST", `${Y}/campus/Coxim/submit`, {})).status, 403);
  assert.equal((await as.coxim("GET", Y)).data.year.councils.COEPE.relatorEmail, undefined, "o campus não vê o e-mail do relator");

  assert.equal((await as.coepe("POST", `${Y}/campus/Coxim/council`, { action: "fix", reason: "" })).status, 400);
  assert.equal((await as.reitoria("POST", `${Y}/campus/Coxim/council`, { action: "approve" })).status, 403, "só o relator decide");
  const fix = await as.coepe("POST", `${Y}/campus/Coxim/council`, { action: "fix", reason: "Incluir o feriado de 13/06." });
  assert.equal(fix.data.year.campusStatus.Coxim.status, "Correção pedida pelo COEPE");
  assert.equal(fix.data.year.campusStatus.Coxim.deadline, plusDays(fix.data.year.today, 5));
  const resent = await as.coxim("POST", `${Y}/campus/Coxim/submit`, {});
  assert.equal(resent.data.year.campusStatus.Coxim.status, "Com o relator do COEPE", "volta direto ao mesmo relator");
  assert.equal(resent.data.year.campusStatus.Coxim.deadline, deadline);

  assert.equal((await as.coxim("POST", `${Y}/council/COEPE/extend`, { days: 5 })).status, 403);
  const extended = await as.reitoria("POST", `${Y}/council/COEPE/extend`, { days: 5 });
  assert.equal(extended.data.year.councils.COEPE.deadline, plusDays(deadline, 5));
  assert.equal(extended.data.year.campusStatus.Coxim.deadline, plusDays(deadline, 5));
  const relator = (await as.admin("GET", "/api/users")).data.find((user) => user.email === "relator.coepe@ifms.edu.br");
  assert.equal(relator.role, "RELATOR");
  assert.equal(relator.accessUntil, plusDays(deadline, 5), "o acesso acompanha o prazo");

  assert.equal((await as.reitoria("POST", `${Y}/council/CONSUP/send`, { relatorEmail: "relator.consup@ifms.edu.br" })).status, 409, "COEPE ainda não aprovou");
  await each(statuses, async (campus, path) => {
    assert.equal((await as.coepe("POST", `${Y}/campus/${path}/council`, { action: "approve" })).status, 200, `aprovação de ${campus}`);
  });
  assert.ok(Object.values((await as.reitoria("GET", Y)).data.year.campusStatus).every((item) => item.status === "Aprovado no COEPE"));
});

test("avisos por e-mail ficam na caixa de saída, com setor e prazo", async () => {
  assert.equal((await as.reitoria("GET", "/api/admin/notifications")).status, 403);
  const { data } = await as.admin("GET", "/api/admin/notifications");
  assert.equal(data.transport, "");
  const find = (to, text) => data.messages.find((message) => message.to === to && message.subject.includes(text));
  const relator = find("relator.coepe@ifms.edu.br", "relator do COEPE");
  assert.ok(relator, "relator recebe o aviso do envio");
  assert.equal(relator.status, "pendente");
  assert.ok(relator.deadline && relator.subject.includes("prazo"), "assunto com o prazo");
  assert.ok(find("coxim@ifms.edu.br", "correção pedida pelo relator do COEPE"), "campus recebe o pedido de correção");
  assert.ok(find("reitoria@ifms.edu.br", "correção pedida pelo relator do COEPE"), "Reitoria recebe cópia");
  assert.ok(find("reitoria@ifms.edu.br", "todos os campi aprovados"), "Reitoria é avisada para enviar ao CONSUP");
  assert.ok(find("coxim@ifms.edu.br", "base publicada"), "campus é avisado da base publicada");
});

test("CONSUP e Ascom: publicação campus a campus e calendário público", async () => {
  assert.equal((await as.admin("POST", "/api/users", { email: "ascom@ifms.edu.br", role: "ASCOM" })).status, 201);
  as.ascom = await login("ascom@ifms.edu.br");
  assert.equal((await as.reitoria("POST", `${Y}/council/CONSUP/send`, { relatorEmail: "relator.consup@ifms.edu.br" })).status, 200);
  as.consup = await login("relator.consup@ifms.edu.br");
  assert.equal((await as.coepe("POST", `${Y}/campus/Coxim/council`, { action: "approve" })).status, 403, "o relator do COEPE não decide no CONSUP");
  assert.equal((await as.consup("POST", `${Y}/campus/Coxim/council`, { action: "approve" })).data.year.campusStatus.Coxim.status, "Na Ascom");

  assert.deepEqual(await (await fetch(`${base}/api/public/years`)).json(), [], "nada publicado ainda");
  assert.equal((await fetch(`${base}/api/public/years/2027-02-01`)).status, 404);
  assert.equal((await as.reitoria("POST", `${Y}/campus/Coxim/publish`, {})).status, 403);
  assert.equal((await as.ascom("POST", `${Y}/campus/Dourados/publish`, {})).status, 409, "Dourados ainda está no CONSUP");
  assert.equal((await as.ascom("POST", `${Y}/campus/Coxim/publish`, {})).data.year.campusStatus.Coxim.status, "Publicado");

  const years = await (await fetch(`${base}/api/public/years`)).json();
  assert.deepEqual(years, [{ id: "2027-02-01", calendar: { start: "2027-02-01", end: "2028-01-30" }, campuses: ["Coxim"] }]);
  assert.equal((await fetch(`${base}/api/public/years/2027-02-01?campus=Dourados`)).status, 404, "Dourados ainda não foi publicado");
  const all = await (await fetch(`${base}/api/public/years/2027-02-01`)).json();
  assert.ok(all.events.length > 0);
  assert.ok(all.events.every((event) => !event.campus || event.campus === "Coxim"), "só a base e os campi publicados");
  assert.equal(JSON.stringify(all).includes("@ifms.edu.br"), false, "não expõe quem editou");
  const coxim = await (await fetch(`${base}/api/public/years/2027-02-01?campus=Coxim`)).json();
  assert.ok(coxim.events.every((event) => !event.campus || event.campus === "Coxim"));
  assert.equal((await fetch(`${base}/api/public/years/2027-02-01?campus=Xyz`)).status, 400);

  const ics = await fetch(`${base}/api/public/years/2027-02-01/calendario.ics?campus=Coxim`);
  assert.equal(ics.status, 200);
  assert.match(ics.headers.get("content-type"), /text\/calendar/);
  assert.match(ics.headers.get("content-disposition"), /calendario-ifms-2027-2028-coxim\.ics/);
  const text = await ics.text();
  assert.ok(text.startsWith("BEGIN:VCALENDAR\r\n") && text.trimEnd().endsWith("END:VCALENDAR"));
  assert.ok(text.includes("DTSTART;VALUE=DATE:20270208"), "início das aulas técnicas");
  assert.ok(text.includes("(reposição de 02/03/2027)"), "a troca gera o dia de reposição");
  assert.ok(text.split("\r\n").every((line) => Buffer.byteLength(line, "utf8") <= 75), "linhas dobradas em 75 bytes");
  assert.equal((await fetch(`${base}/api/public/years`, { method: "POST" })).status, 405);
  assert.equal((await fetch(`${base}/publico`)).status, 200);

  // Todos publicados: o ano fica travado.
  const statuses = (await as.admin("GET", Y)).data.year.campusStatus;
  await each(statuses, async (campus, path) => {
    if (statuses[campus].status === "Com o relator do CONSUP") await as.consup("POST", `${Y}/campus/${path}/council`, { action: "approve" });
    if (campus !== "Coxim") assert.equal((await as.ascom("POST", `${Y}/campus/${path}/publish`, {})).status, 200, `publicação de ${campus}`);
  });
  const final = await as.admin("GET", Y);
  assert.equal(final.data.year.finalPublished, true);
  assert.equal((await as.admin("POST", `${Y}/events`, { type: "Feriado Municipal", title: "x", start: "2027-03-01", end: "2027-03-01", campus: "Coxim" })).status, 409);
  assert.equal((await as.admin("DELETE", Y, {})).status, 409, "ano com calendário final não é excluído");

  // Só o Administrador reabre um campus já publicado.
  assert.equal((await as.reitoria("POST", `${Y}/campus/Coxim/review`, { action: "reopen" })).status, 403);
  const reopened = await as.admin("POST", `${Y}/campus/Coxim/review`, { action: "reopen" });
  assert.equal(reopened.data.year.campusStatus.Coxim.status, "Devolvido pela Reitoria");
  assert.equal(reopened.data.year.finalPublished, false);
});

test("campus reaberto depois dos conselhos volta a seguir o fluxo sozinho", async () => {
  // Coxim foi reaberto com o ano já publicado: corrige, a Reitoria analisa e envia só ele ao COEPE.
  assert.equal((await as.coxim("POST", `${Y}/campus/Coxim/submit`, {})).data.year.campusStatus.Coxim.status, "Em análise na Reitoria");
  const sent = await as.reitoria("POST", `${Y}/council/COEPE/send`, { relatorEmail: "relator.coepe@ifms.edu.br" });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.year.campusStatus.Coxim.status, "Com o relator do COEPE");
  assert.equal(sent.data.year.campusStatus.Dourados.status, "Publicado", "os outros campi não mudam");
  assert.equal((await as.reitoria("POST", `${Y}/council/COEPE/send`, { relatorEmail: "relator.coepe@ifms.edu.br" })).status, 409, "nenhum campus pronto");
});

test("relator: o acesso termina no fim do prazo", async () => {
  const expired = await as.admin("PUT", "/api/users/relator.coepe@ifms.edu.br", { email: "relator.coepe@ifms.edu.br", role: "RELATOR", accessUntil: "2020-01-01" });
  assert.equal(expired.status, 200);
  assert.equal((await as.coepe("GET", Y)).status, 401, "a sessão aberta deixa de valer");
  const response = await fetch(`${base}/api/auth/dev`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"email":"relator.coepe@ifms.edu.br"}' });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /acesso de relator terminou em 01\/01\/2020/);
});

test("feriados em lote: tudo ou nada", async () => {
  const draft = await as.reitoria("POST", "/api/years", { start: "2029-02-01", end: "2030-01-31" });
  assert.equal(draft.status, 201);
  const batchUrl = "/api/years/2029-02-01/events/batch";
  const bad = await as.reitoria("POST", batchUrl, { events: [
    { type: "Feriado Nacional", title: "Tiradentes", start: "2029-04-21", end: "2029-04-21" },
    { type: "Feriado Nacional", title: "Fora do ano", start: "2031-01-01", end: "2031-01-01" },
  ] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /^Evento 2 \("Fora do ano"\): .*Nada foi gravado\.$/, "diz qual evento foi recusado");
  assert.equal((await as.reitoria("GET", "/api/years/2029-02-01")).data.year.events.length, 0, "nada foi gravado");
  const holidays = rules.holidaysInPeriod("2029-02-01", "2030-01-31");
  const ok = await as.reitoria("POST", batchUrl, { events: holidays.map((holiday) => ({ type: holiday.type, title: holiday.title, start: holiday.date, end: holiday.date })) });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.year.events.length, holidays.length);
  assert.equal((await as.coxim("POST", batchUrl, { events: [{ type: "Feriado Nacional", title: "x", start: "2029-04-21", end: "2029-04-21" }] })).status, 403);
  assert.equal((await as.reitoria("DELETE", "/api/years/2029-02-01", {})).status, 200);
});

test("novo ano copia a base deslocada, inclusive a reposição das trocas", async () => {
  const response = await as.reitoria("POST", "/api/years", { start: "2028-02-01", end: "2029-01-31", copyFrom: "2027-02-01", includeCampusEvents: true });
  assert.equal(response.status, 201);
  const swap = response.data.year.events.find((event) => event.type === "Troca de Dia Letivo");
  assert.equal(swap.start, "2028-03-02");
  assert.equal(swap.swapDate, "2028-03-06");
  assert.equal(response.data.year.basePublished, false);
});

test("exclusão de ano: Reitoria só antes de publicar a base", async () => {
  assert.equal((await as.coxim("DELETE", "/api/years/2028-02-01", {})).status, 403);
  assert.equal((await as.reitoria("DELETE", Y, {})).status, 409, "base publicada");
  assert.equal((await as.reitoria("DELETE", "/api/years/2028-02-01", {})).status, 200);
  assert.equal((await as.reitoria("GET", "/api/years/2028-02-01")).status, 404);
});

test("auditoria: gravada no servidor e restrita à Reitoria", async () => {
  assert.equal((await as.coxim("GET", "/api/audit")).status, 403);
  const { data } = await as.reitoria("GET", "/api/audit");
  const actions = data.map((entry) => entry.action);
  for (const action of ["Calendário base publicado", "Ano letivo excluído", "Período do ano letivo alterado", "Usuário cadastrado"]) {
    assert.ok(actions.includes(action), action);
  }
});

test("tipos informativos e títulos longos, como no calendário oficial", async () => {
  const draft = await as.reitoria("POST", "/api/years", { start: "2030-02-01", end: "2031-01-31" });
  assert.equal(draft.status, 201);
  const title = "Início das aulas do 1º semestre letivo de 2030 para os estudantes ingressantes dos cursos de Graduação";
  assert.ok(title.length > 80);
  const created = await as.reitoria("POST", "/api/years/2030-02-01/events", { type: "Prazo ou atividade", title, start: "2030-02-10", end: "2030-02-10", affectsSchoolDay: true });
  assert.equal(created.status, 200);
  assert.equal(created.data.year.events[0].affectsSchoolDay, false, "prazo nunca conta como dia letivo");
  const boundary = await as.reitoria("POST", "/api/years/2030-02-01/events", { type: "Início/Fim de aulas Técnicas", title: "Aulas", start: "2030-02-11", end: "2030-02-22", semester: 1, affectsSchoolDay: true });
  assert.equal(boundary.status, 200);
  assert.equal(boundary.data.year.events.find((event) => event.title === "Aulas").affectsSchoolDay, false, "início/fim de aulas nunca soma o período inteiro");
  const adjustWithClasses = await as.reitoria("POST", "/api/years/2030-02-01/events", { type: "Ajuste de horário", title: "Quarta com aulas de sexta", start: "2030-03-20", end: "2030-03-20", campus: "Coxim", classesOf: 5 });
  assert.equal(adjustWithClasses.status, 200);
  assert.equal(adjustWithClasses.data.year.events.find((event) => event.title === "Quarta com aulas de sexta").classesOf, 5, "grava o \"Com aulas de\"");
  assert.equal((await as.reitoria("POST", "/api/years/2030-02-01/events", { type: "Ajuste de horário", title: "Inválido", start: "2030-03-20", end: "2030-03-20", campus: "Coxim", classesOf: 0 })).status, 400);
  const recessWithClasses = await as.reitoria("POST", "/api/years/2030-02-01/events", { type: "Recesso institucional", title: "Sem aulas de", start: "2030-03-21", end: "2030-03-21", classesOf: 2 });
  assert.equal(recessWithClasses.data.year.events.find((event) => event.title === "Sem aulas de").classesOf, null, "só tipos com \"Com aulas de\" guardam o campo");
  assert.equal((await as.reitoria("POST", "/api/years/2030-02-01/events", { type: "Prazo ou atividade", title: "x".repeat(201), start: "2030-02-10", end: "2030-02-10" })).status, 400);
  const recess = await as.reitoria("POST", "/api/years/2030-02-01/events", { type: "Recesso institucional", title: "Carnaval - Recesso", start: "2030-03-06", end: "2030-03-06" });
  assert.equal(recess.status, 200, "a Reitoria lança recesso na base");
  assert.equal(recess.data.year.events.find((event) => event.type === "Recesso institucional").campus, "", "vale para todos os campi");
  const adjust = await as.reitoria("POST", "/api/years/2030-02-01/events", { type: "Ajuste de horário", title: "Ajuste referente à sexta-feira", start: "2030-03-18", end: "2030-03-18", campus: "Coxim" });
  assert.equal(adjust.status, 200, "a Reitoria inclui ajuste de horário para um campus");
  assert.equal((await as.reitoria("DELETE", "/api/years/2030-02-01", {})).status, 200);
  assert.equal((await fetch(`${base}/impressao`)).status, 200);
  const guide = await fetch(`${base}/ajuda`);
  assert.equal(guide.status, 200, "guia abre sem login");
  assert.match(await guide.text(), /Guia de uso para a Reitoria e os campi/);
  assert.equal((await fetch(`${base}/privacidade`)).status, 200, "aviso de privacidade sem login");
  const icon = await fetch(`${base}/favicon.ico`);
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get("content-type"), /image\/svg\+xml/);
});

test("situação e cópia do banco: só o Administrador", async () => {
  assert.equal((await as.reitoria("GET", "/api/admin/status")).status, 403);
  const status = await as.admin("GET", "/api/admin/status");
  assert.equal(status.status, 200);
  assert.ok(status.data.database.counts.users >= 4);
  assert.ok(status.data.database.createdAt);
  assert.ok("persistent" in status.data.storage);

  const cookieOf = async (email) => {
    const response = await fetch(`${base}/api/auth/dev`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
    return response.headers.get("set-cookie").split(";")[0];
  };
  const denied = await fetch(`${base}/api/admin/backup`, { headers: { cookie: await cookieOf("reitoria@ifms.edu.br") } });
  assert.equal(denied.status, 403);
  const backup = await fetch(`${base}/api/admin/backup`, { headers: { cookie: await cookieOf("admin@ifms.edu.br") } });
  assert.equal(backup.status, 200);
  assert.match(backup.headers.get("content-disposition"), /attachment; filename="calendario-backup-\d{4}-\d{2}-\d{2}\.db"/);
  const bytes = Buffer.from(await backup.arrayBuffer());
  assert.equal(bytes.subarray(0, 16).toString("latin1"), "SQLite format 3\u0000", "arquivo SQLite válido");

  // A cópia abre como banco e tem os mesmos usuários.
  const { DatabaseSync } = require("node:sqlite");
  const copyPath = path.join(dataDir, "copia.db");
  fs.writeFileSync(copyPath, bytes);
  const copy = new DatabaseSync(copyPath);
  assert.equal(copy.prepare("SELECT COUNT(*) AS total FROM users").get().total, status.data.database.counts.users);
  copy.close();
  const audit = await as.reitoria("GET", "/api/audit");
  assert.ok(audit.data.some((entry) => entry.action === "Cópia do banco baixada" && entry.user === "admin@ifms.edu.br"));
});

test("prazo de guarda da auditoria apaga só os registros antigos", () => {
  const { DatabaseSync } = require("node:sqlite");
  const file = path.join(dataDir, "auditoria.db");
  const probe = new DatabaseSync(file);
  probe.exec("CREATE TABLE audit (id INTEGER PRIMARY KEY, at TEXT NOT NULL, action TEXT)");
  probe.prepare("INSERT INTO audit (at, action) VALUES (datetime('now', '-400 days'), 'antigo'), (datetime('now', '-10 days'), 'recente')").run();
  probe.close();
  const script = `process.env.DATABASE_PATH = ${JSON.stringify(file)}; const db = require(${JSON.stringify(path.join(__dirname, "..", "db.js"))}); console.log(db.purgeAudit(365), db.purgeAudit(0));`;
  const output = require("node:child_process").execFileSync(process.execPath, ["-e", script], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(output.trim(), "1 0", "remove 1 registro com mais de 365 dias; com 0 não remove nada");
});

test("endereços inválidos não derrubam o servidor", async () => {
  assert.equal((await as.reitoria("GET", "/api/years/%E0")).status, 400);
  assert.equal((await fetch(`${base}/%E0`)).status, 400);
  assert.equal((await fetch(`${base}/health`)).status, 200);
});
