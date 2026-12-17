// API do calendário: anos letivos, eventos, fluxo de aprovação e auditoria.
// Todas as regras de permissão são conferidas aqui; o navegador só esconde botões.
const campuses = require("./public/campuses.js");
const rules = require("./public/rules.js");
const workflow = require("./public/workflow.js");
const db = require("./db");
const { notify } = require("./notifications");

const S = Object.fromEntries(Object.entries(workflow.statuses).map(([key, config]) => [key, config.label]));
const institutionalEmailPattern = /^[a-z0-9._%+-]+@ifms\.edu\.br$/;

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const courses = ["", ...Object.keys(rules.courseRules)];

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const isReitoria = (user) => user.role === "REITORIA" || user.role === "ADMIN";

function requireReitoria(user) {
  if (!isReitoria(user)) throw new ApiError(403, "Ação restrita à Reitoria.");
}

function formatDate(isoDate) {
  return isoDate.split("-").reverse().join("/");
}

function yearLabel(year) {
  const startYear = year.start.slice(0, 4);
  const endYear = year.end.slice(0, 4);
  return startYear === endYear ? startYear : `${startYear}/${endYear}`;
}

function eventLabel(event) {
  const dates = event.swapDate
    ? `${formatDate(event.start)} trocado por ${formatDate(event.swapDate)}`
    : `${formatDate(event.start)} a ${formatDate(event.end)}`;
  const classes = event.classesOf ? ` · aulas de ${rules.weekdayNames[event.classesOf]}` : "";
  return `${event.title} (${dates}${classes} · ${event.campus || rules.allCampusesLabel})`;
}

function isValidDate(value) {
  return isoDatePattern.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
}

// Mesmo dia e mês, deslocado em anos; 29/02 vira 28/02 em ano não bissexto.
function shiftDate(isoDate, years) {
  const [yearPart, month, day] = isoDate.split("-").map(Number);
  const targetYear = yearPart + years;
  const lastDay = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
  return `${targetYear}-${String(month).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

// O relator só enxerga os anos em que foi indicado para algum conselho.
function loadYear(id, user = null) {
  const year = db.getYear(id);
  if (!year || (user?.role === "RELATOR" && !db.relatorYearIds(user.email).includes(year.id))) throw new ApiError(404, "Ano letivo não encontrado.");
  return year;
}

// Monta e grava os e-mails de uma movimentação (ver notifications.js).
function notifyFlow(year, message) {
  notify({ yearId: year.id, yearLabel: yearLabel(year), ...message });
}

// O que cada perfil enxerga: o campus vê só os eventos e o status dele.
function yearPayload(yearId, user) {
  const year = loadYear(yearId, user);
  let events = db.listEvents(yearId);
  let campusStatus = db.getCampusStatuses(yearId);
  if (user.role === "CAMPUS") {
    events = rules.eventsForCampus(events, user.campus);
    campusStatus = { [user.campus]: campusStatus[user.campus] };
  }
  // Relatores de cada conselho; o campus vê só o conselho e o prazo, sem o e-mail do relator.
  const councils = Object.fromEntries(
    Object.entries(db.getCouncilReviews(yearId)).map(([council, review]) => [
      council,
      user.role === "CAMPUS" ? { deadline: review.deadline } : review,
    ]),
  );
  return {
    id: year.id,
    calendar: { start: year.start, end: year.end },
    basePublished: year.basePublished,
    finalPublished: year.finalPublished,
    events,
    campusStatus,
    councils,
    today: db.today(),
  };
}

function audit(user, year, action, oldValue, newValue) {
  db.addAudit({ user: user.email, yearId: year?.id ?? null, action, oldValue, newValue });
}

function validateEventInput(body, year, user) {
  const type = String(body.type || "");
  const config = rules.eventTypes[type];
  if (!config) throw new ApiError(400, "Tipo de evento inválido.");
  const title = String(body.title || "").trim();
  if (!title || title.length > 200) throw new ApiError(400, "Informe um título com até 200 caracteres.");
  const start = String(body.start || "");
  // A troca é sempre de um dia por outro.
  const end = config.swap ? start : String(body.end || "");
  if (!isValidDate(start) || !isValidDate(end) || end < start) throw new ApiError(400, "Datas inválidas.");
  if (start < year.start || end > year.end) throw new ApiError(400, "As datas devem estar dentro do período do ano letivo.");
  let swapDate = null;
  if (config.swap) {
    swapDate = String(body.swapDate || "");
    if (!isValidDate(swapDate)) throw new ApiError(400, "Informe o dia que passa a ser letivo na troca.");
    if (swapDate === start) throw new ApiError(400, "Na troca, o dia que passa a ser letivo deve ser diferente do dia que deixa de ser.");
    if (swapDate < year.start || swapDate > year.end) throw new ApiError(400, "O dia de reposição deve estar dentro do período do ano letivo.");
  }
  const course = String(body.course || "");
  if (!courses.includes(course)) throw new ApiError(400, "Curso inválido.");
  // "Com aulas de": dia da semana (segunda a sábado) cujo horário o dia segue.
  let classesOf = null;
  if (config.classesOf && body.classesOf !== undefined && body.classesOf !== null && body.classesOf !== "") {
    classesOf = Number(body.classesOf);
    if (!Number.isInteger(classesOf) || classesOf < 1 || classesOf > 6) throw new ApiError(400, "Escolha um dia da semana de segunda a sábado em \"Com aulas de\".");
  }

  let campus = String(body.campus || "");
  if (config.scope === "CAMPUS") {
    if (user.role === "CAMPUS") campus = user.campus;
    if (!campuses.includes(campus)) throw new ApiError(400, "Selecione o campus do evento.");
  } else if (campus && !campuses.includes(campus)) {
    throw new ApiError(400, "Campus inválido.");
  }

  return {
    type,
    title,
    start,
    end,
    scope: config.scope,
    course,
    semester: rules.boundaryTypes.includes(type) ? (Number(body.semester) === 2 ? 2 : 1) : null,
    affectsSchoolDay: rules.canCountAsSchoolDay(type) && Boolean(body.affectsSchoolDay),
    campus,
    swapDate,
    classesOf,
  };
}

// Regras de quem pode incluir, alterar ou remover um evento.
function assertCanWriteEvent(user, year, event, { isNew }) {
  if (year.finalPublished) throw new ApiError(409, "O calendário final está publicado. Reabra-o para fazer alterações.");
  if (event.scope === "REITORIA") {
    if (!isReitoria(user)) throw new ApiError(403, "Somente a Reitoria altera os eventos do calendário base.");
    if (year.basePublished) throw new ApiError(409, "O calendário base já foi publicado e não pode mais ser alterado.");
    return;
  }
  if (user.role === "CAMPUS") {
    if (event.campus !== user.campus) throw new ApiError(403, "Você só pode alterar eventos do seu campus.");
    if (!year.basePublished) throw new ApiError(409, "Aguarde a Reitoria publicar o calendário base.");
    const { status } = db.getCampusStatuses(year.id)[user.campus];
    if (!rules.editableStatuses.includes(status)) throw new ApiError(409, "O calendário do campus foi enviado ou aprovado e não pode ser alterado.");
    return;
  }
  if (!isReitoria(user)) throw new ApiError(403, "Seu perfil não altera eventos.");
  if (user.role === "REITORIA" && isNew && !rules.eventTypes[event.type].addableByReitoria) {
    throw new ApiError(403, "No calendário do campus, a Reitoria inclui apenas feriados municipais.");
  }
  // Com os conselhos, a Ascom ou já publicado, o calendário do campus não muda.
  const { status } = db.getCampusStatuses(year.id)[event.campus] || {};
  if (status && !rules.editableStatuses.includes(status) && status !== S.EDITING && status !== S.REITORIA) {
    throw new ApiError(409, `O calendário de ${event.campus} está na etapa "${status}" e não pode ser alterado agora.`);
  }
}

function createYear(body, user) {
  requireReitoria(user);
  const start = String(body.start || "");
  const end = String(body.end || "");
  if (!isValidDate(start) || !isValidDate(end) || end <= start) throw new ApiError(400, "A data de fim deve ser posterior à data de início.");
  const overlapping = db.listYears().find((year) => start <= year.end && end >= year.start);
  if (overlapping) throw new ApiError(409, `O período se sobrepõe ao ano letivo ${yearLabel(overlapping)}.`);

  let events = [];
  let skipped = 0;
  const source = body.copyFrom ? loadYear(String(body.copyFrom)) : null;
  if (source) {
    const offset = Number(start.slice(0, 4)) - Number(source.start.slice(0, 4));
    const candidates = db.listEvents(source.id).filter((event) => body.includeCampusEvents || event.scope === "REITORIA");
    events = candidates
      .map((event) => ({
        ...event,
        start: shiftDate(event.start, offset),
        end: shiftDate(event.end, offset),
        swapDate: event.swapDate ? shiftDate(event.swapDate, offset) : null,
      }))
      .filter((event) => event.start >= start && event.end <= end && (!event.swapDate || (event.swapDate >= start && event.swapDate <= end)));
    skipped = candidates.length - events.length;
  }
  const year = db.createYear({ start, end }, events, campuses, user.email);
  audit(user, year, "Ano letivo criado", source ? `Cópia de ${yearLabel(source)}` : "-", `${formatDate(start)} a ${formatDate(end)} · ${events.length} evento(s)`);
  return { status: 201, body: { year: yearPayload(year.id, user), copied: events.length, skipped } };
}

function setStatus(year, user, campus, status, { reason = "", submitted = false, deadline } = {}) {
  const current = db.getCampusStatuses(year.id)[campus];
  const due = deadline === undefined ? workflow.deadlineFor(status, db.today()) : deadline;
  db.setCampusStatus(year.id, campus, { status, reason, deadline: due, submitted }, user.email);
  audit(user, year, "Status alterado", `${campus}: ${current.status}`, `${campus}: ${status}${reason ? ` (${reason})` : ""}`);
  return due;
}

function publishBase(year, user) {
  requireReitoria(user);
  if (year.basePublished) throw new ApiError(409, "O calendário base já está publicado.");
  db.setYearFlags(year.id, { basePublished: true });
  audit(user, year, "Calendário base publicado", "Em edição", "Publicado (não pode mais ser alterado)");
  // Começa o prazo dos campi para montar o calendário.
  const deadline = workflow.deadlineFor(S.EDITING, db.today());
  campuses.forEach((campus) => {
    db.setCampusStatus(year.id, campus, { status: S.EDITING, deadline }, user.email);
    notifyFlow(year, {
      sector: "CAMPUS",
      campus,
      subject: `${campus}: base publicada, monte o calendário do campus`,
      lines: [
        `A Reitoria publicou o calendário base ${yearLabel(year)}.`,
        `Inclua os eventos do campus ${campus} (feriados municipais, recessos, sábados letivos, trocas) e envie o calendário à Reitoria.`,
      ],
      deadline,
    });
  });
}

function campusStatus(year, campus) {
  if (!campuses.includes(campus)) throw new ApiError(404, "Campus não encontrado.");
  return db.getCampusStatuses(year.id)[campus];
}

// Campus envia à Reitoria (primeira vez ou depois de devolvido) ou reenvia ao relator que pediu a correção.
function submitCampus(year, user, campus) {
  if (!(user.role === "ADMIN" || (user.role === "CAMPUS" && user.campus === campus))) {
    throw new ApiError(403, "Você só pode enviar o calendário do seu campus.");
  }
  if (!year.basePublished) throw new ApiError(409, "Aguarde a Reitoria publicar o calendário base.");
  const current = campusStatus(year, campus);
  if (!rules.editableStatuses.includes(current.status)) throw new ApiError(409, `O calendário está na etapa "${current.status}" e não pode ser enviado agora.`);
  const events = rules.eventsForCampus(db.listEvents(year.id), campus);
  if (!rules.meetsSchoolDayRules(events)) {
    throw new ApiError(409, "Envio bloqueado: cada semestre precisa ter exatamente 100 dias letivos em cada curso.");
  }
  const council = workflow.configOf(current.status).council;
  if (!council) {
    setStatus(year, user, campus, S.REITORIA, { submitted: true });
    notifyFlow(year, {
      sector: "REITORIA",
      subject: `${campus} enviou o calendário para análise`,
      lines: [`O campus ${campus} enviou o calendário ${yearLabel(year)} para a análise da Reitoria.`],
    });
    return;
  }
  // Reenvio ao mesmo relator, com o prazo que ele já tinha (a Reitoria pode prorrogar).
  const review = db.getCouncilReviews(year.id)[council];
  const target = workflow.councils[council].review;
  setStatus(year, user, campus, S[target], { submitted: true, deadline: review.deadline });
  notifyFlow(year, {
    sector: council,
    email: review.relatorEmail,
    subject: `${campus} reenviou o calendário corrigido`,
    lines: [`O campus ${campus} corrigiu o calendário ${yearLabel(year)} conforme pedido pelo relator do ${council} e o reenviou para análise.`],
    deadline: review.deadline,
  });
  notifyFlow(year, {
    sector: "REITORIA",
    subject: `${campus} reenviou o calendário ao relator do ${council}`,
    lines: [`Cópia para acompanhamento: o campus ${campus} reenviou o calendário corrigido ao relator do ${council}.`],
  });
}

// Reitoria devolve ao campus (com motivo) durante a análise. O Administrador pode reabrir em qualquer etapa.
function reviewCampus(year, user, campus, body) {
  requireReitoria(user);
  const current = campusStatus(year, campus);
  const action = String(body.action || "");
  const reason = String(body.reason || "").trim().slice(0, 500);
  if (action === "return") {
    if (current.status !== S.REITORIA) throw new ApiError(409, `${campus} não está em análise na Reitoria.`);
    if (!reason) throw new ApiError(400, "Informe o motivo da devolução.");
  } else if (action === "reopen") {
    if (user.role !== "ADMIN") throw new ApiError(403, "Somente o Administrador reabre um calendário em outra etapa.");
    if (rules.editableStatuses.includes(current.status)) throw new ApiError(409, `${campus} já está com o campus.`);
  } else {
    throw new ApiError(400, "Ação inválida.");
  }
  const text = action === "reopen" ? reason || "Reaberto pelo Administrador." : reason;
  const deadline = setStatus(year, user, campus, S.RETURNED, { reason: text });
  if (year.finalPublished) db.setYearFlags(year.id, { finalPublished: false });
  notifyFlow(year, {
    sector: "CAMPUS",
    campus,
    subject: `${campus}: calendário devolvido para ajustes`,
    lines: [`A Reitoria devolveu o calendário ${yearLabel(year)} do campus ${campus} para ajustes.`, `Motivo: ${text}`, "Faça as correções e envie novamente."],
    deadline,
  });
}

// Reitoria envia todos os campi ao relator do conselho, que ganha acesso até o fim do prazo.
// Com o conselho já acionado, envia os campi que ficaram para trás (ex.: reabertos pelo Administrador).
function sendToCouncil(year, user, council, body) {
  requireReitoria(user);
  const config = workflow.councils[council];
  const email = String(body.relatorEmail || "").trim().toLowerCase();
  if (!institutionalEmailPattern.test(email)) throw new ApiError(400, "Informe o e-mail @ifms.edu.br do relator.");
  const existing = db.findUser(email);
  if (existing && existing.role !== "RELATOR") throw new ApiError(409, `${email} já tem outro perfil no sistema. Indique outro e-mail para o relator.`);
  const statuses = db.getCampusStatuses(year.id);
  const previous = db.getCouncilReviews(year.id)[council];
  const ready = campuses.filter((campus) => statuses[campus].status === S[config.from]);
  if (!previous && ready.length !== campuses.length) {
    const missing = campuses.filter((campus) => !ready.includes(campus));
    throw new ApiError(409, `Todos os campi precisam estar em "${S[config.from]}" para enviar ao ${config.label}. Faltam: ${missing.join(", ")}.`);
  }
  if (!ready.length) throw new ApiError(409, `Nenhum campus está em "${S[config.from]}" para enviar ao ${config.label}.`);
  const fresh = workflow.addDays(db.today(), config.reviewDays);
  const deadline = previous && previous.deadline > fresh ? previous.deadline : fresh;
  db.setCouncilReview(year.id, council, { relatorEmail: email, deadline }, user.email);
  db.grantRelatorAccess(email, deadline, user.email);
  ready.forEach((campus) => setStatus(year, user, campus, S[config.review], { deadline }));
  // Quem já está com o relator acompanha o prazo e o relator atual.
  campuses
    .filter((campus) => statuses[campus].status === S[config.review])
    .forEach((campus) => db.setCampusStatus(year.id, campus, { status: S[config.review], deadline }, user.email));
  audit(user, year, `Enviado ao relator do ${config.label}`, "-", `${email} · ${ready.length} campus(i) · prazo ${formatDate(deadline)}`);
  notifyFlow(year, {
    sector: council,
    email,
    subject: `Calendário para análise do relator do ${config.label}`,
    lines: [
      `Você foi indicado(a) como relator(a) do ${config.label} para o calendário acadêmico ${yearLabel(year)}.`,
      `${ready.length === campuses.length ? `Os calendários dos ${campuses.length} campi estão` : `O calendário de ${ready.join(", ")} está`} disponível para análise. Entre no sistema com sua conta Google institucional (${email}).`,
      "Para cada campus, aprove ou peça correção; os pedidos de correção vão direto ao campus.",
      `Seu acesso fica liberado até ${formatDate(deadline)}.`,
    ],
    deadline,
  });
  ready.forEach((campus) =>
    notifyFlow(year, {
      sector: "CAMPUS",
      campus,
      subject: `${campus}: calendário enviado ao relator do ${config.label}`,
      lines: [`A Reitoria enviou o calendário ${yearLabel(year)} do campus ${campus} ao relator do ${config.label}. Se houver correções, o campus receberá o pedido.`],
    }),
  );
}

// Prorroga a análise do conselho (e o acesso do relator) por mais alguns dias.
function extendCouncil(year, user, council, body) {
  requireReitoria(user);
  const review = db.getCouncilReviews(year.id)[council];
  if (!review) throw new ApiError(409, `O calendário ainda não foi enviado ao ${council}.`);
  const days = Number(body.days);
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new ApiError(400, "Informe de 1 a 30 dias de prorrogação.");
  const from = review.deadline > db.today() ? review.deadline : db.today();
  const deadline = workflow.addDays(from, days);
  db.extendCouncilReview(year.id, council, deadline);
  db.grantRelatorAccess(review.relatorEmail, deadline, user.email);
  const statuses = db.getCampusStatuses(year.id);
  const reviewStatus = S[workflow.councils[council].review];
  campuses
    .filter((campus) => statuses[campus].status === reviewStatus)
    .forEach((campus) => db.setCampusStatus(year.id, campus, { status: reviewStatus, deadline }, user.email));
  audit(user, year, `Prazo do ${council} prorrogado`, formatDate(review.deadline), formatDate(deadline));
  notifyFlow(year, {
    sector: council,
    email: review.relatorEmail,
    subject: `Prazo do ${council} prorrogado`,
    lines: [`A Reitoria prorrogou o prazo da análise do ${council} do calendário ${yearLabel(year)}. Seu acesso fica liberado até ${formatDate(deadline)}.`],
    deadline,
  });
}

// Relator aprova o campus ou pede correção (que vai direto ao campus).
function councilDecision(year, user, campus, body) {
  const current = campusStatus(year, campus);
  const council = workflow.configOf(current.status)?.council;
  const reviewKey = workflow.keyOf(current.status);
  if (!council || reviewKey !== workflow.councils[council].review) throw new ApiError(409, `${campus} não está com relator de conselho.`);
  const review = db.getCouncilReviews(year.id)[council];
  const isRelator = user.role === "RELATOR" && review?.relatorEmail === user.email;
  if (!isRelator && user.role !== "ADMIN") throw new ApiError(403, `Somente o relator do ${council} analisa este calendário.`);
  const config = workflow.councils[council];
  const action = String(body.action || "");
  if (action === "fix") {
    const reason = String(body.reason || "").trim().slice(0, 1000);
    if (!reason) throw new ApiError(400, "Descreva as correções necessárias.");
    const deadline = setStatus(year, user, campus, S[config.fix], { reason });
    notifyFlow(year, {
      sector: "CAMPUS",
      campus,
      subject: `${campus}: correção pedida pelo relator do ${council}`,
      lines: [
        `O relator do ${council} pediu correções no calendário ${yearLabel(year)} do campus ${campus}:`,
        reason,
        `Faça as correções e reenvie: o calendário volta direto ao relator do ${council}.`,
      ],
      deadline,
    });
    notifyFlow(year, {
      sector: "REITORIA",
      subject: `${campus}: correção pedida pelo relator do ${council}`,
      lines: [`Cópia para acompanhamento: o relator do ${council} pediu correções ao campus ${campus}.`, reason],
      deadline,
    });
    return;
  }
  if (action !== "approve") throw new ApiError(400, "Ação inválida.");
  setStatus(year, user, campus, S[config.approved], { reason: "" });
  if (council === "CONSUP") {
    notifyFlow(year, {
      sector: "ASCOM",
      subject: `${campus}: calendário aprovado, pronto para publicação`,
      lines: [`O calendário ${yearLabel(year)} do campus ${campus} foi aprovado pelo relator do CONSUP. Confira e publique no site.`],
    });
    return;
  }
  const statuses = db.getCampusStatuses(year.id);
  if (campuses.every((item) => statuses[item].status === S[config.approved])) {
    notifyFlow(year, {
      sector: "REITORIA",
      subject: `${config.label}: todos os campi aprovados`,
      lines: [`O relator do ${config.label} aprovou o calendário ${yearLabel(year)} de todos os campi. Já é possível enviar ao relator do CONSUP.`],
    });
  }
}

// Ascom publica o calendário do campus no site; com todos publicados, o ano fica travado.
function publishCampus(year, user, campus) {
  if (user.role !== "ASCOM" && user.role !== "ADMIN") throw new ApiError(403, "Somente a Ascom publica o calendário.");
  const current = campusStatus(year, campus);
  if (current.status !== S.ASCOM) throw new ApiError(409, `${campus} não está com a Ascom.`);
  setStatus(year, user, campus, S.PUBLISHED);
  const statuses = db.getCampusStatuses(year.id);
  if (campuses.every((item) => statuses[item].status === S.PUBLISHED)) {
    db.setYearFlags(year.id, { finalPublished: true });
    audit(user, year, "Calendário final publicado", "Em análise", "Todos os campi publicados");
  }
  notifyFlow(year, {
    sector: "CAMPUS",
    campus,
    subject: `${campus}: calendário publicado`,
    lines: [`A Ascom publicou o calendário ${yearLabel(year)} do campus ${campus}.`],
  });
  notifyFlow(year, {
    sector: "REITORIA",
    subject: `${campus}: calendário publicado pela Ascom`,
    lines: [`A Ascom publicou o calendário ${yearLabel(year)} do campus ${campus}.`],
  });
}

// Quando a Reitoria mexe no calendário de um campus que está em análise na Reitoria, ele volta
// ao campus: a mudança pode alterar a contagem de dias letivos e precisa ser revista.
function reopenAfterReitoriaChange(year, user, campus, description) {
  if (user.role === "CAMPUS" || !campus) return null;
  const current = db.getCampusStatuses(year.id)[campus];
  if (!current || current.status !== S.REITORIA) return null;
  const reason = `Devolvido automaticamente: a Reitoria ${description}. Revise a contagem e envie novamente.`;
  const deadline = setStatus(year, user, campus, S.RETURNED, { reason });
  notifyFlow(year, {
    sector: "CAMPUS",
    campus,
    subject: `${campus}: calendário devolvido após alteração da Reitoria`,
    lines: [reason],
    deadline,
  });
  return campus;
}

function writeEvent(year, user, method, eventId, body) {
  const reopened = [];
  const reopen = (campus, description) => {
    const result = reopenAfterReitoriaChange(year, user, campus, description);
    if (result) reopened.push(result);
  };
  if (method === "POST") {
    const event = validateEventInput(body, year, user);
    assertCanWriteEvent(user, year, event, { isNew: true });
    const created = db.createEvent(year.id, event, user.email);
    audit(user, year, event.scope === "CAMPUS" ? "Evento do campus incluído" : "Evento da base incluído", "-", eventLabel(created));
    if (event.scope === "CAMPUS") reopen(event.campus, `incluiu "${created.title}" em ${formatDate(created.start)}`);
    return reopened;
  }
  const existing = db.getEvent(year.id, eventId);
  if (!existing) throw new ApiError(404, "Evento não encontrado.");
  if (user.role === "CAMPUS" && existing.campus && existing.campus !== user.campus) throw new ApiError(404, "Evento não encontrado.");
  assertCanWriteEvent(user, year, existing, { isNew: false });
  if (method === "DELETE") {
    db.deleteEvent(year.id, eventId);
    audit(user, year, "Evento removido", eventLabel(existing), "-");
    if (existing.scope === "CAMPUS") reopen(existing.campus, `removeu "${existing.title}"`);
    return reopened;
  }
  const event = validateEventInput(body, year, user);
  if (event.scope !== existing.scope) throw new ApiError(400, "Não é possível trocar um evento entre a base e o calendário do campus.");
  assertCanWriteEvent(user, year, event, { isNew: false });
  const updated = db.updateEvent(year.id, eventId, event, user.email);
  audit(user, year, "Evento alterado", eventLabel(existing), eventLabel(updated));
  if (event.scope === "CAMPUS") {
    reopen(existing.campus, `alterou "${existing.title}"`);
    if (event.campus !== existing.campus) reopen(event.campus, `incluiu "${updated.title}" em ${formatDate(updated.start)}`);
  }
  return reopened;
}

// Vários eventos de uma vez (feriados sugeridos): ou todos entram, ou nenhum.
// Usado pelos feriados sugeridos e pela importação de planilha.
function writeEventBatch(year, user, body) {
  const list = Array.isArray(body.events) ? body.events : [];
  if (!list.length || list.length > 500) throw new ApiError(400, "Envie de 1 a 500 eventos.");
  return list.flatMap((item, index) => {
    try {
      return writeEvent(year, user, "POST", null, item);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const title = String(item?.title || "").slice(0, 60);
      throw new ApiError(error.status, `Evento ${index + 1}${title ? ` ("${title}")` : ""}: ${error.message} Nada foi gravado.`);
    }
  });
}

// Corrigir o período só antes de publicar a base, e sem deixar eventos de fora.
function updateYearPeriod(year, user, body) {
  requireReitoria(user);
  if (year.basePublished) throw new ApiError(409, "O período não pode ser alterado depois de publicada a base.");
  const start = String(body.start || "");
  const end = String(body.end || "");
  if (!isValidDate(start) || !isValidDate(end) || end <= start) throw new ApiError(400, "A data de fim deve ser posterior à data de início.");
  const overlapping = db.listYears().find((item) => item.id !== year.id && start <= item.end && end >= item.start);
  if (overlapping) throw new ApiError(409, `O período se sobrepõe ao ano letivo ${yearLabel(overlapping)}.`);
  const outside = db.listEvents(year.id).filter((event) => event.start < start || event.end > end || (event.swapDate && (event.swapDate < start || event.swapDate > end)));
  if (outside.length) {
    throw new ApiError(409, `${outside.length} evento(s) ficariam fora do novo período, por exemplo "${outside[0].title}" em ${formatDate(outside[0].start)}. Ajuste ou remova esses eventos antes.`);
  }
  db.updateYearPeriod(year.id, { start, end });
  audit(user, year, "Período do ano letivo alterado", `${formatDate(year.start)} a ${formatDate(year.end)}`, `${formatDate(start)} a ${formatDate(end)}`);
}

// A Reitoria exclui enquanto a base não foi publicada; o Administrador, até a publicação final.
function deleteYear(year, user) {
  requireReitoria(user);
  if (year.finalPublished) throw new ApiError(409, "Um ano com calendário final publicado não pode ser excluído.");
  if (year.basePublished && user.role !== "ADMIN") throw new ApiError(409, "Depois de publicada a base, só o Administrador pode excluir o ano letivo.");
  const total = db.listEvents(year.id).length;
  db.deleteYear(year.id);
  audit(user, year, "Ano letivo excluído", `${yearLabel(year)} · ${total} evento(s)`, "-");
}

// Rotas: /api/years, /api/years/:id, /api/years/:id/{publish-base,events[/:eventId],campus/:campus/{submit,review,council,publish},council/:council/{send,extend}}, /api/audit
async function handleCalendarApi(req, res, url, user, { sendJson, readJson }) {
  const parts = url.pathname.split("/").slice(2).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      throw new ApiError(400, "Endereço inválido.");
    }
  });
  const method = req.method;
  // Corpo lido uma vez, antes das transações (que são síncronas).
  const body = method === "GET" ? {} : await readJson(req);

  if (parts[0] === "audit" && parts.length === 1 && method === "GET") {
    requireReitoria(user);
    return sendJson(res, 200, db.listAudit());
  }
  if (parts[0] !== "years") throw new ApiError(404, "Rota não encontrada.");

  if (parts.length === 1) {
    if (method === "GET") {
      const allowed = user.role === "RELATOR" ? new Set(db.relatorYearIds(user.email)) : null;
      const years = db.listYears().filter((year) => !allowed || allowed.has(year.id));
      return sendJson(res, 200, years.map(({ id, start, end, basePublished, finalPublished }) => ({ id, calendar: { start, end }, basePublished, finalPublished })));
    }
    if (method === "POST") {
      const result = createYear(body, user);
      return sendJson(res, result.status, result.body);
    }
  }

  const year = loadYear(parts[1], user);
  const [, , resource, resourceId, subAction] = parts;
  const respond = () => sendJson(res, 200, { year: yearPayload(year.id, user) });

  if (!resource && method === "GET") return respond();
  if (!resource && method === "PUT") {
    db.transaction(() => updateYearPeriod(year, user, body));
    return respond();
  }
  if (!resource && method === "DELETE") {
    db.transaction(() => deleteYear(year, user));
    return sendJson(res, 200, { ok: true });
  }
  if (resource === "publish-base" && method === "POST" && parts.length === 3) {
    db.transaction(() => publishBase(year, user));
    return respond();
  }
  if (resource === "council" && parts.length === 5 && method === "POST" && workflow.councils[resourceId]) {
    if (subAction === "send") {
      db.transaction(() => sendToCouncil(year, user, resourceId, body));
      return respond();
    }
    if (subAction === "extend") {
      db.transaction(() => extendCouncil(year, user, resourceId, body));
      return respond();
    }
  }
  if (resource === "events" && resourceId === "batch" && parts.length === 4 && method === "POST") {
    const reopened = db.transaction(() => writeEventBatch(year, user, body));
    return sendJson(res, 200, { year: yearPayload(year.id, user), reopened: [...new Set(reopened)] });
  }
  if (resource === "events" && ((parts.length === 3 && method === "POST") || (parts.length === 4 && ["PUT", "DELETE"].includes(method)))) {
    const reopened = db.transaction(() => writeEvent(year, user, method, resourceId, body));
    return sendJson(res, 200, { year: yearPayload(year.id, user), reopened });
  }
  if (resource === "campus" && parts.length === 5 && method === "POST" && campuses.includes(resourceId)) {
    const actions = { submit: () => submitCampus(year, user, resourceId), review: () => reviewCampus(year, user, resourceId, body), council: () => councilDecision(year, user, resourceId, body), publish: () => publishCampus(year, user, resourceId) };
    if (actions[subAction]) {
      db.transaction(actions[subAction]);
      return respond();
    }
  }
  throw new ApiError(404, "Rota não encontrada.");
}

// --- Calendário público: só anos com calendário final publicado, sem dados de quem editou. ---

const publicEventFields = ({ id, type, title, start, end, course, semester, campus, swapDate }) => ({ id, type, title, start, end, course, semester, campus, swapDate });

// Campi que a Ascom já publicou num ano.
function publishedCampuses(yearId) {
  const statuses = db.getCampusStatuses(yearId);
  return campuses.filter((campus) => statuses[campus]?.status === S.PUBLISHED);
}

function publishedYear(id) {
  const year = db.getYear(id);
  if (!year || !publishedCampuses(year.id).length) throw new ApiError(404, "Calendário publicado não encontrado.");
  return year;
}

function icsText(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

// Linhas do iCalendar têm no máximo 75 bytes; o restante continua na linha seguinte com um espaço.
function foldIcsLine(line) {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts = [];
  let current = "";
  for (const char of line) {
    if (Buffer.byteLength(current + char, "utf8") > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = "";
    }
    current += char;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function buildIcs(year, events, campus) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const compact = (isoDate) => isoDate.replace(/-/g, "");
  const scope = campus ? `Campus ${campus}` : rules.allCampusesLabel;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//IFMS//Calendario Academico//PT-BR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText(`Calendário IFMS ${yearLabel(year)} - ${scope}`)}`,
  ];
  const vevent = (uid, date, endExclusive, summary, description) => {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${uid}@calendario.ifms.edu.br`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(date)}`,
      `DTEND;VALUE=DATE:${compact(endExclusive)}`,
      `SUMMARY:${icsText(summary)}`,
      `DESCRIPTION:${icsText(description)}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    );
  };
  events.forEach((event) => {
    const where = event.campus || rules.allCampusesLabel;
    const course = event.course ? ` · ${event.course}` : "";
    if (event.swapDate) {
      vevent(`${event.id}-origem`, event.start, rules.addDays(event.start, 1), `${event.title} (sem aula; reposição em ${formatDate(event.swapDate)})`, `${event.type} · ${where}${course}`);
      vevent(`${event.id}-reposicao`, event.swapDate, rules.addDays(event.swapDate, 1), `${event.title} (reposição de ${formatDate(event.start)})`, `${event.type} · ${where}${course}`);
      return;
    }
    vevent(event.id, event.start, rules.addDays(event.end, 1), event.title, `${event.type} · ${where}${course}`);
  });
  lines.push("END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

// Rotas sem login: /api/public/years, /api/public/years/:id, /api/public/years/:id/calendario.ics?campus=
function handlePublicApi(req, res, url, { sendJson }) {
  if (req.method !== "GET") throw new ApiError(405, "Método não permitido.");
  const parts = url.pathname.split("/").slice(3).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      throw new ApiError(400, "Endereço inválido.");
    }
  });
  if (parts[0] !== "years") throw new ApiError(404, "Rota não encontrada.");
  if (parts.length === 1) {
    return sendJson(
      res,
      200,
      db.listYears()
        .map((year) => ({ year, published: publishedCampuses(year.id) }))
        .filter((item) => item.published.length)
        .map(({ year, published }) => ({ id: year.id, calendar: { start: year.start, end: year.end }, campuses: published })),
    );
  }
  const year = publishedYear(parts[1]);
  const published = publishedCampuses(year.id);
  const campus = url.searchParams.get("campus") || "";
  if (campus && !campuses.includes(campus)) throw new ApiError(400, "Campus inválido.");
  if (campus && !published.includes(campus)) throw new ApiError(404, "O calendário deste campus ainda não foi publicado.");
  // Sem campus: a base e os eventos dos campi já publicados.
  const all = db.listEvents(year.id);
  const events = (campus ? rules.eventsForCampus(all, campus) : all.filter((event) => !event.campus || published.includes(event.campus))).map(publicEventFields);
  if (parts.length === 2) {
    return sendJson(res, 200, { id: year.id, calendar: { start: year.start, end: year.end }, campuses: published, events });
  }
  if (parts.length === 3 && parts[2] === "calendario.ics") {
    const fileName = `calendario-ifms-${yearLabel(year).replace("/", "-")}${campus ? `-${campus.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, "-").toLowerCase()}` : ""}.ics`;
    res.writeHead(200, {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-cache",
    });
    res.end(buildIcs(year, events, campus));
    return;
  }
  throw new ApiError(404, "Rota não encontrada.");
}

module.exports = { handleCalendarApi, handlePublicApi, buildIcs, ApiError, audit };
