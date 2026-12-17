// A lista de campi vem de /campuses.js, compartilhada com o servidor.
const allCampuses = "Todos os campi";

const monthNames = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];

// Tipos de evento, cursos e contagem de dias letivos vêm de /rules.js, compartilhado com o servidor.
const { eventTypes, courseRules, semesters, boundaryTypes, editableStatuses } = calendarRules;

const roles = {
  REITORIA: {
    label: "Reitoria",
    permissions: ["init-calendar", "publish-base", "reitoria-events", "edit-any-event", "approve-calendar", "view-all-campi", "view-audit", "import-events"],
  },
  CAMPUS: {
    label: "Campus",
    permissions: ["campus-events", "submit-calendar", "import-events"],
  },
  // Relator do COEPE ou do CONSUP: vê todos os campi e aprova ou pede correção, sem editar.
  RELATOR: {
    label: "Relator (conselho)",
    permissions: ["view-all-campi", "council-review"],
  },
  ASCOM: {
    label: "Ascom",
    permissions: ["view-all-campi", "publish-campus"],
  },
  ADMIN: {
    label: "Administrador (TI)",
    permissions: [
      "init-calendar",
      "publish-base",
      "reitoria-events",
      "campus-events",
      "submit-calendar",
      "edit-any-event",
      "approve-calendar",
      "view-all-campi",
      "view-audit",
      "manage-admin",
      "import-events",
      "council-review",
      "publish-campus",
    ],
  },
};

// No navegador ficam só preferências de tela; os dados do calendário vêm do servidor.
const storageKey = "calendar-ifms-ui-v1";

let state = loadState();
let currentUser = null;
let users = [];
let academicYears = [];
let currentYear = null;
let auditEntries = [];
let adminStatus = null;

function nowLabel() {
  return new Date().toLocaleString("pt-BR");
}

function loadState() {
  const defaults = { role: "REITORIA", userCampus: campuses[0], activeYearId: "", selectedCampus: allCampuses, selectedMonthIndex: 0, eventFilter: "Todos" };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(storageKey) || "{}") };
  } catch {
    return defaults;
  }
}

function saveState() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Preferências de tela são opcionais.
  }
}

function year() {
  return currentYear;
}

function sortedYears() {
  return academicYears;
}

function isFinalPublished() {
  return Boolean(year()?.finalPublished);
}

// A cor do evento vem do tipo, para não depender do que está gravado.
function decorateYear(data) {
  data.events = data.events.map((event) => ({ ...event, color: eventTypes[event.type]?.color || "#e5e7eb" }));
  return data;
}

// Todo texto digitado por usuários passa por aqui antes de entrar no HTML (evita XSS).
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("visible");
  setTimeout(() => toast.classList.remove("visible"), 2600);
}

function can(permission) {
  return roles[state.role].permissions.includes(permission);
}

function currentCampus() {
  return state.role === "CAMPUS" ? state.userCampus : state.selectedCampus;
}

function visibleCampuses() {
  return state.role === "CAMPUS" ? [state.userCampus] : campuses;
}

function campusCanEdit(campus) {
  return Boolean(year()?.basePublished) && !isFinalPublished() && editableStatuses.includes(year().campusStatus[campus]?.status);
}

// Espelha as regras do servidor, que é quem decide de fato.
function canEditEvent(event) {
  if (isFinalPublished()) return false;
  if (event.scope === "REITORIA") return can("reitoria-events") && !year().basePublished;
  if (can("edit-any-event")) {
    // Com os conselhos, a Ascom ou publicado, nem a Reitoria altera o calendário do campus.
    const status = year().campusStatus[event.campus]?.status;
    return !status || editableStatuses.includes(status) || status === flow.statuses.REITORIA.label;
  }
  return event.campus === state.userCampus && campusCanEdit(state.userCampus);
}

// --- Fluxo do calendário (etapas em /workflow.js) ---
const flow = calendarWorkflow;

function statusKey(campus) {
  return flow.keyOf(year().campusStatus[campus]?.status);
}

function deadlineLabel(deadline) {
  return flow.deadlineText(deadline, year().today);
}

// Classe da etiqueta: com o campus para corrigir, publicado, atrasado ou em andamento.
function deadlineClass(deadline) {
  const days = flow.daysLeft(deadline, year().today);
  if (days === null) return "";
  return days < 0 ? "late" : days <= 2 ? "soon" : "";
}

function anyCampusPublished() {
  return campuses.some((campus) => statusKey(campus) === "PUBLISHED");
}

// Conselho em que o usuário é o relator (no ano aberto), se houver.
function relatorCouncil() {
  if (state.role !== "RELATOR") return null;
  return Object.keys(flow.councils).find((council) => year().councils?.[council]?.relatorEmail === currentUser.email) || null;
}

function selectedCampusEvents() {
  return scopedCampusEvents(true);
}

function scopedCampusEvents(applyEventFilter, campus = currentCampus()) {
  return year().events.filter((event) => {
    const campusMatches = campus === allCampuses || event.campus === "" || event.campus === campus;
    const typeMatches = !applyEventFilter || state.eventFilter === "Todos" || event.type === state.eventFilter;
    return campusMatches && typeMatches;
  });
}

function getAcademicMonths() {
  const months = [];
  const current = new Date(`${year().calendar.start.slice(0, 7)}-01T00:00:00`);
  const last = new Date(`${year().calendar.end.slice(0, 7)}-01T00:00:00`);
  while (current <= last) {
    const label = monthNames[current.getMonth()];
    months.push({ label, short: label.slice(0, 3), year: current.getFullYear(), month: current.getMonth() });
    current.setMonth(current.getMonth() + 1);
  }
  return months;
}

function academicYearLabel(calendar = year().calendar) {
  const startYear = calendar.start.slice(0, 4);
  const endYear = calendar.end.slice(0, 4);
  return startYear === endYear ? startYear : `${startYear}/${endYear}`;
}

function isInAcademicPeriod(date) {
  return date >= year().calendar.start && date <= year().calendar.end;
}

function dateRange(start, end) {
  return calendarRules.dateRange(start, end);
}

function render() {
  applyPermissions();
  if (!year()) {
    renderEmptyState();
    return;
  }
  if (state.selectedMonthIndex >= getAcademicMonths().length) state.selectedMonthIndex = 0;
  renderHeader();
  applyPermissions();
  renderFilters();
  renderMetrics();
  renderCampusStatus();
  renderValidation();
  renderLegend();
  renderAnnual();
  renderMonthly();
  renderApproval();
  renderAudit();
  renderUsers();
  renderNotice();
  renderReportScope();
  renderEvents();
  renderReviewWarnings();
  document.querySelector('[data-action="open-holidays"]').hidden = !can("reitoria-events") || year().basePublished;
  document.getElementById("publicLinkNotice").hidden = !anyCampusPublished();
  const submitButton = document.getElementById("submitButton");
  const ownKey = state.role === "CAMPUS" ? statusKey(state.userCampus) : null;
  const council = ownKey && flow.statuses[ownKey].council;
  submitButton.textContent = council ? `Reenviar ao relator do ${council}` : "Enviar à Reitoria";
  document.getElementById("publicLink").href = `/publico?ano=${encodeURIComponent(year().id)}`;
  const publishButton = document.querySelector('[data-action="publish-base"]');
  publishButton.disabled = year().basePublished;
  publishButton.textContent = year().basePublished ? "Base publicada" : "Publicar base";
  document.querySelector('[data-action="open-reitoria-event"]').textContent = year().basePublished ? "Incluir feriado municipal" : "Incluir evento da Reitoria";
  const calendarStatus = document.getElementById("calendarStatus");
  calendarStatus.textContent = isFinalPublished() ? "Todos os campi publicados" : year().basePublished ? "Base publicada" : "Base em edição";
  calendarStatus.className = `tag ${year().basePublished ? "approved" : "pending"}`;
}

// Sem ano letivo cadastrado: só o cabeçalho, a auditoria e os usuários fazem sentido.
function renderEmptyState() {
  document.getElementById("roleLabel").textContent = state.role === "CAMPUS" ? `Campus ${state.userCampus}` : roles[state.role].label;
  document.getElementById("userBadge").textContent = currentUser.email;
  document.getElementById("periodLabel").textContent = "Nenhum ano letivo cadastrado.";
  document.getElementById("annualTitle").textContent = "Calendário acadêmico";
  document.getElementById("yearFilter").innerHTML = "<option>Nenhum ano letivo</option>";
  ["metrics", "campusStatus", "validationSummary", "legend", "months", "monthGrid", "monthTotals", "approvalRows", "reportOutput", "eventRows", "reviewWarnings"].forEach((id) => {
    document.getElementById(id).innerHTML = "";
  });
  const notice = document.getElementById("calendarNotice");
  notice.hidden = false;
  notice.className = "notice";
  notice.textContent = can("init-calendar")
    ? "Nenhum ano letivo cadastrado. Clique em “Novo ano letivo”, no topo, para começar."
    : "Nenhum ano letivo cadastrado ainda. Aguarde a Reitoria criar o calendário.";
  renderAudit();
  renderUsers();
}

function renderNotice() {
  const notice = document.getElementById("calendarNotice");
  const item = state.role === "CAMPUS" ? year().campusStatus[state.userCampus] : null;
  const key = item ? flow.keyOf(item.status) : null;
  const due = item?.deadline ? ` Prazo: ${deadlineLabel(item.deadline)}.` : "";
  let text = "";
  let tone = "";
  if (item && !year().basePublished) {
    text = "Aguardando a Reitoria publicar o calendário base para incluir os eventos do campus.";
  } else if (key === "EDITING") {
    text = `Monte o calendário do campus e envie à Reitoria.${due}`;
    tone = deadlineClass(item.deadline) ? "warning" : "";
  } else if (key === "RETURNED") {
    text = `Calendário devolvido pela Reitoria: "${item.reason}". Faça os ajustes e envie novamente.${due}`;
    tone = "warning";
  } else if (key === "COEPE_FIX" || key === "CONSUP_FIX") {
    const council = flow.statuses[key].council;
    text = `O relator do ${council} pediu correções: "${item.reason}". Corrija e reenvie: o calendário volta direto ao relator.${due}`;
    tone = "warning";
  } else if (key === "PUBLISHED") {
    text = `Calendário ${academicYearLabel()} do campus publicado pela Ascom.`;
    tone = "success";
  } else if (item) {
    text = `Calendário enviado. Etapa atual: ${item.status} (${flow.sectorOf(item.status)}).${due}`;
  } else if (state.role === "RELATOR") {
    const council = relatorCouncil();
    const review = council && year().councils[council];
    const waiting = council ? campuses.filter((campus) => statusKey(campus) === flow.councils[council].review).length : 0;
    text = council
      ? `Você é relator(a) do ${council}. ${waiting} campus(i) aguardam sua análise na tela Fluxo. Prazo: ${deadlineLabel(review.deadline)}.`
      : "Nenhum calendário aguarda sua análise neste ano letivo.";
    tone = waiting ? "warning" : "";
  } else if (state.role === "ASCOM") {
    const waiting = campuses.filter((campus) => statusKey(campus) === "ASCOM").length;
    text = waiting ? `${waiting} calendário(s) aprovado(s) aguardam publicação na tela Fluxo.` : "Nenhum calendário aguarda publicação.";
    tone = waiting ? "warning" : "";
  } else if (isFinalPublished()) {
    text = `Calendário ${academicYearLabel()} publicado em todos os campi. Os eventos estão travados para edição.`;
    tone = "success";
  } else if (year().basePublished) {
    text = "Calendário base publicado: os eventos da Reitoria não podem mais ser alterados. Acompanhe os campi na tela Fluxo.";
  } else if (can("publish-base")) {
    text = "Calendário base em edição. Confira todos os eventos antes de publicar: depois de publicada, a base não pode mais ser alterada.";
    tone = "warning";
  }
  notice.hidden = !text;
  notice.textContent = text;
  notice.className = `notice ${tone}`;
}

function scopeLabel() {
  const campus = currentCampus();
  return campus === allCampuses ? "Todos os campi" : `Campus ${campus}`;
}

function renderReportScope() {
  document.getElementById("reportScope").textContent =
    `Ano letivo ${academicYearLabel()} · ${scopeLabel()}. Para outro ano ou campus, troque nos seletores do topo.`;
}

function renderHeader() {
  document.getElementById("roleLabel").textContent =
    state.role === "CAMPUS" ? `Campus ${state.userCampus}` : roles[state.role].label;
  document.getElementById("periodLabel").textContent =
    `Período letivo: ${formatDate(year().calendar.start)} a ${formatDate(year().calendar.end)}`;
  document.getElementById("annualTitle").textContent = `Calendário acadêmico ${academicYearLabel()}`;
  document.getElementById("userBadge").textContent = currentUser.email;
  document.getElementById("monthHint").textContent =
    state.role === "CAMPUS"
      ? "Eventos da Reitoria são bloqueados. Seus eventos locais podem ser editados e arrastados enquanto o calendário do campus estiver com o campus (em edição ou em correção). Dê dois cliques em um dia para incluir um evento ou em um evento para editá-lo."
      : year().basePublished
        ? "A base está publicada e não pode mais ser alterada. Você pode incluir feriados municipais e ajustar os eventos dos campi. Dê dois cliques em um dia para incluir um feriado municipal."
        : "Você pode editar, remover e arrastar os eventos da base até publicá-la. Dê dois cliques em um dia para incluir um evento ou em um evento para editá-lo.";
}

function applyPermissions() {
  document.querySelectorAll("[data-permission]").forEach((element) => {
    element.hidden = !can(element.dataset.permission);
  });
  const activeNav = document.querySelector("nav button.active");
  if (activeNav?.hidden) showView("dashboard");
}

function showView(viewId) {
  document.querySelectorAll("nav button").forEach((item) => item.classList.toggle("active", item.dataset.view === viewId));
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === viewId));
  // No celular o menu é uma faixa que rola para o lado: mantém a opção ativa à vista e volta ao topo.
  if (window.matchMedia("(max-width: 980px)").matches) {
    document.querySelector("nav button.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    window.scrollTo({ top: 0 });
  }
}

function renderFilters() {
  const yearFilter = document.getElementById("yearFilter");
  yearFilter.innerHTML = sortedYears()
    .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(`Ano letivo ${academicYearLabel(item.calendar)}`)}</option>`)
    .join("");
  yearFilter.value = state.activeYearId;

  const campusFilter = document.getElementById("campusFilter");
  const campusOptions = state.role === "CAMPUS" ? [state.userCampus] : [allCampuses, ...campuses];
  campusFilter.innerHTML = campusOptions.map((campus) => `<option>${campus}</option>`).join("");
  campusFilter.value = currentCampus();
  campusFilter.disabled = state.role === "CAMPUS";

  const eventFilter = document.getElementById("eventFilter");
  eventFilter.innerHTML =
    '<option value="Todos">Todos os eventos</option>' +
    Object.keys(eventTypes).map((type) => `<option value="${type}">${type}</option>`).join("");
  eventFilter.value = state.eventFilter;

  const monthSelector = document.getElementById("monthSelector");
  monthSelector.innerHTML = getAcademicMonths()
    .map((month, index) => `<option value="${index}">${month.label} ${month.year}</option>`)
    .join("");
  monthSelector.value = String(state.selectedMonthIndex);
  document.getElementById("previousMonth").disabled = state.selectedMonthIndex <= 0;
  document.getElementById("nextMonth").disabled = state.selectedMonthIndex >= getAcademicMonths().length - 1;
}

function goToMonth(index) {
  const last = getAcademicMonths().length - 1;
  state.selectedMonthIndex = Math.min(Math.max(index, 0), last);
  saveState();
  render();
}

function renderMetrics() {
  const shown = visibleCampuses();
  const statuses = shown.map((campus) => year().campusStatus[campus]);
  const sectorOf = (item) => flow.configOf(item.status)?.sector;
  const withCampus = statuses.filter((item) => sectorOf(item) === "CAMPUS").length;
  const withReitoria = statuses.filter((item) => sectorOf(item) === "REITORIA").length;
  const withCouncils = statuses.filter((item) => ["COEPE", "CONSUP"].includes(sectorOf(item))).length;
  const published = statuses.filter((item) => flow.keyOf(item.status) === "PUBLISHED").length;
  const withAscom = statuses.filter((item) => sectorOf(item) === "ASCOM").length;
  document.getElementById("metrics").innerHTML = `
    <article><span>${withCampus}</span><small>Com os campi</small></article>
    <article><span>${withReitoria}</span><small>Na Reitoria</small></article>
    <article><span>${withCouncils}</span><small>Com os relatores (COEPE/CONSUP)</small></article>
    <article><span>${published}</span><small>Publicados${withAscom ? ` · ${withAscom} na Ascom` : ""}</small></article>
  `;
}

function renderCampusStatus() {
  document.getElementById("campusStatus").innerHTML = visibleCampuses()
    .map((campus) => {
      const item = year().campusStatus[campus];
      const due = item?.deadline ? `<small class="deadline ${deadlineClass(item.deadline)}">${escapeHtml(deadlineLabel(item.deadline))}</small>` : "";
      return `<div class="status-row"><strong>${campus}</strong><span class="status-cell"><span class="tag ${statusClass(item?.status)}">${escapeHtml(item?.status)}</span>${due}</span></div>`;
    })
    .join("");
}

function renderLegend() {
  document.getElementById("legend").innerHTML = Object.entries(eventTypes)
    .map(([name, config]) => `<span class="legend-item"><span class="swatch" style="background:${config.color}"></span>${name}</span>`)
    .join("");
}

function renderAnnual() {
  const events = selectedCampusEvents();
  document.getElementById("months").innerHTML = getAcademicMonths()
    .map((month) => {
      const key = `${month.year}-${String(month.month + 1).padStart(2, "0")}`;
      // Cada evento entra no mês em que começa; Início/Fim de aulas em período entra também no mês do fim.
      const monthEvents = events.flatMap((event) => {
        const items = event.start.slice(0, 7) === key ? [{ event, date: event.start }] : [];
        if (calendarRules.isBoundary(event) && event.end !== event.start && event.end.slice(0, 7) === key) items.push({ event, date: event.end });
        return items;
      });
      const eventHtml = monthEvents
        .map(({ event, date }) => `<div class="event ${escapeHtml(event.scope.toLowerCase())}" style="background:${escapeHtml(event.color)}">${escapeHtml(eventTitle(event, { date }))}<small>${escapeHtml(event.type)}</small></div>`)
        .join("");
      return `<article class="month"><strong>${month.short} ${month.year}</strong>${eventHtml || '<p class="empty">Sem eventos</p>'}</article>`;
    })
    .join("");
}

function renderMonthly() {
  const month = getAcademicMonths()[state.selectedMonthIndex];
  document.getElementById("monthlyTitle").textContent = `${month.label} ${month.year}`;
  const first = new Date(month.year, month.month, 1);
  const totalDays = new Date(month.year, month.month + 1, 0).getDate();
  const offset = (first.getDay() + 6) % 7;
  const cells = [];
  const tecnicoDates = courseSchoolDates("Técnico");
  const graduationDates = courseSchoolDates("Graduação");
  const monthStart = `${month.year}-${String(month.month + 1).padStart(2, "0")}-01`;
  const monthEnd = `${month.year}-${String(month.month + 1).padStart(2, "0")}-${String(totalDays).padStart(2, "0")}`;
  const inMonth = (date) => date >= monthStart && date <= monthEnd;
  // Eventos que tocam o mês, inclusive os que começaram antes, e trocas com reposição no mês.
  const monthEvents = selectedCampusEvents().filter(
    (event) =>
      (calendarRules.isBoundary(event) ? calendarRules.shownDates(event).some(inMonth) : event.start <= monthEnd && event.end >= monthStart) ||
      (event.swapDate && inMonth(event.swapDate)),
  );

  ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"].forEach((day) => cells.push(`<div class="weekday">${day}</div>`));
  for (let i = 0; i < offset; i += 1) cells.push('<div class="day muted"></div>');
  for (let day = 1; day <= totalDays; day += 1) {
    const iso = `${month.year}-${String(month.month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (!isInAcademicPeriod(iso)) {
      cells.push(`<div class="day muted"><div class="day-head"><strong>${day}</strong><span class="day-kind">Fora do período</span></div></div>`);
      continue;
    }
    const eventsHtml = [
      ...monthEvents.filter((event) => calendarRules.isShownOn(event, iso)).map((event) => eventMarkup(event, { date: iso })),
      ...monthEvents.filter((event) => event.swapDate === iso).map((event) => eventMarkup(event, { replacement: true })),
    ].join("");
    const tecnico = tecnicoDates.has(iso);
    const graduation = graduationDates.has(iso);
    const schoolDayClass = tecnico || graduation ? "school-day" : "non-school-day";
    const badges = [
      tecnico ? '<span class="day-badge tecnico">T</span>' : "",
      graduation ? '<span class="day-badge graduacao">G</span>' : "",
    ].join("");
    const label = tecnico || graduation ? "Letivo" : "Não letivo";
    cells.push(`<div class="day ${schoolDayClass}" data-date="${iso}">
      <div class="day-head"><strong>${day}</strong><span class="day-kind">${label}</span></div>
      <div class="day-badges">${badges}</div>
      ${eventsHtml}
    </div>`);
  }
  document.getElementById("monthGrid").innerHTML = cells.join("");
  renderMonthTotals(monthEvents);
}

function eventTitle(event, { replacement = false, date = null } = {}) {
  // Início/Fim de aulas em período: diz se aquele dia é o início ou o fim.
  if (calendarRules.isBoundary(event) && event.start !== event.end && date) {
    return `${event.title} (${date === event.start ? "início" : "fim"})`;
  }
  const classes = event.classesOf ? ` · aulas de ${calendarRules.weekdayNames[event.classesOf]}` : "";
  if (!event.swapDate) return `${event.title}${classes}`;
  if (replacement) return `${event.title} (reposição de ${formatDate(event.start)})${classes}`;
  return replacement ? `${event.title} (reposição de ${formatDate(event.start)})` : `${event.title} → ${formatDate(event.swapDate)}`;
}

function eventMarkup(event, { replacement = false, date = null } = {}) {
  const editable = canEditEvent(event);
  const draggable = editable ? 'draggable="true"' : "";
  const actionButtons = editable
    ? `<div class="event-actions">
    <button class="event-edit" type="button" data-action="edit-event" data-event-id="${escapeHtml(event.id)}" title="Editar evento">✎</button>
    <button class="event-remove" type="button" data-action="remove-event" data-event-id="${escapeHtml(event.id)}" title="Remover evento">×</button>
  </div>`
    : "";
  const origin = event.scope === "REITORIA" ? `Reitoria${event.campus ? ` · ${event.campus}` : ""}` : event.campus || "Campus";
  return `<div class="event ${escapeHtml(event.scope.toLowerCase())}" ${draggable} data-event-id="${escapeHtml(event.id)}" style="background:${escapeHtml(event.color)}">
    <span>${escapeHtml(eventTitle(event, { replacement, date }))}</span>${actionButtons}<small>${escapeHtml(origin)}</small>
  </div>`;
}

function renderMonthTotals(monthEvents) {
  const month = getAcademicMonths()[state.selectedMonthIndex];
  const monthStart = `${month.year}-${String(month.month + 1).padStart(2, "0")}-01`;
  const monthEnd = `${month.year}-${String(month.month + 1).padStart(2, "0")}-${String(new Date(month.year, month.month + 1, 0).getDate()).padStart(2, "0")}`;
  const inMonth = (date) => date >= monthStart && date <= monthEnd;
  const tecnicoDays = [...courseSchoolDates("Técnico")].filter(inMonth).length;
  const graduationDays = [...courseSchoolDates("Graduação")].filter(inMonth).length;
  const localEvents = monthEvents.filter((event) => event.scope === "CAMPUS").length;
  const reitoriaEvents = monthEvents.filter((event) => event.scope === "REITORIA").length;
  document.getElementById("monthTotals").innerHTML = `
    <dt>Dias letivos técnicos</dt><dd>${tecnicoDays}</dd>
    <dt>Dias letivos graduação</dt><dd>${graduationDays}</dd>
    <dt>Eventos da Reitoria</dt><dd>${reitoriaEvents}</dd>
    <dt>Eventos locais</dt><dd>${localEvents}</dd>
    <dt>Legenda</dt><dd><span class="day-badge tecnico">T</span> <span class="day-badge graduacao">G</span></dd>
  `;
  renderMonthWeekdays(inMonth, monthStart, monthEnd);
}

// Aulas de cada dia da semana no mês e, nos semestres que passam pelo mês, o total do semestre
// comparado ao exigido (Técnico: 20 de cada; Graduação: 17).
function renderMonthWeekdays(inMonth, monthStart, monthEnd) {
  const events = countingEvents();
  const monthRows = Object.keys(courseRules).map((course) => ({
    label: course === "Técnico" ? "Téc." : "Grad.",
    title: course,
    weekdays: courseRules[course].allowedWeekdays,
    counts: calendarRules.weekdayCounts(events, course, [...courseSchoolDates(course)].filter(inMonth)),
  }));
  const semesterRows = Object.keys(courseRules).flatMap((course) =>
    semesters
      .filter((semester) => {
        const bounds = getSemesterBoundaries(course, semester);
        return bounds.start && bounds.start !== bounds.end && bounds.start <= monthEnd && bounds.end >= monthStart;
      })
      .map((semester) => {
        const distribution = calendarRules.weekdayDistribution(events, course, semester);
        return {
          label: `${course === "Técnico" ? "Téc." : "Grad."} ${semester}º`,
          title: `${course} · ${semester}º semestre`,
          weekdays: courseRules[course].allowedWeekdays,
          counts: Object.fromEntries(distribution.days.map((item) => [item.weekday, item.count])),
          min: distribution.min,
          max: distribution.max,
          outside: distribution.outside,
        };
      }),
  );
  document.getElementById("monthWeekdays").innerHTML = `
    <h3>Aulas por dia da semana no mês</h3>
    ${weekdayTable(monthRows)}
    ${semesterRows.length ? `<h3>No semestre</h3>${weekdayTable(semesterRows)}<p class="hint">Em vermelho, o que sai do equilíbrio: Técnico ${calendarRules.weekdayRange("Técnico").label} de cada dia; Graduação ${calendarRules.weekdayRange("Graduação").label}. Para balancear, troque o dia letivo, use "Com aulas de" num ajuste de horário ou inclua um sábado letivo.</p>` : ""}`;
}

// Tabela Seg a Sáb; com "required", pinta de vermelho os valores diferentes do exigido.
function weekdayTable(rows) {
  const days = [1, 2, 3, 4, 5, 6];
  const header = days.map((day) => `<th>${calendarRules.weekdayShort[day]}</th>`).join("");
  const body = rows
    .map((row) => {
      const cells = days
        .map((day) => {
          if (!row.weekdays.includes(day)) {
            const extra = row.counts[day] || 0;
            return extra ? `<td class="count-off" title="Sem dia correspondente: informe &quot;Com aulas de&quot;">${extra}</td>` : "<td>–</td>";
          }
          const count = row.counts[day] || 0;
          if (row.min === undefined) return `<td>${count}</td>`;
          const ok = count >= row.min && count <= row.max;
          return `<td class="${ok ? "count-ok" : "count-off"}" title="Esperado: ${row.min === row.max ? row.min : `${row.min} a ${row.max}`}">${count}</td>`;
        })
        .join("");
      return `<tr><th${row.title ? ` title="${escapeHtml(row.title)}"` : ""}>${escapeHtml(row.label)}</th>${cells}</tr>`;
    })
    .join("");
  return `<div><table class="weekday-table"><thead><tr><th></th>${header}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderValidation() {
  const counts = countSchoolDays();
  const semesterCards = Object.entries(counts.byCourse).flatMap(([course, results]) =>
    results.map((result, index) =>
      validationCard(`${course} - ${semesters[index]}º semestre`, result.total, courseRules[course].requiredDaysPerSemester, result.periodLabel, { course, semester: semesters[index] }),
    ),
  );
  const weekdayCards = Object.keys(courseRules).flatMap((course) =>
    semesters.map((semester) => weekdayCard(course, semester)),
  );
  document.getElementById("validationSummary").innerHTML = [...semesterCards, ...weekdayCards].join("");
}

function validationCard(title, actual, required, detail = "", target = null) {
  const diff = actual - required;
  const width = Math.min(100, Math.round((actual / required) * 100));
  const text = diff === 0 ? "Regra atendida." : diff < 0 ? `Faltam ${Math.abs(diff)} dias.` : `Excede ${diff} dias.`;
  return `<div class="validation-card">
    <strong>${title}</strong>
    <div class="bar ${diff === 0 ? "" : "warning"}"><span style="width:${width}%"></span></div>
    <p>${actual}/${required} dias letivos. ${text}</p>
    ${detail ? `<p>${detail}</p>` : ""}
    ${target ? `<button type="button" class="link-button" data-action="count-detail" data-course="${target.course}" data-semester="${target.semester}">Ver dias</button>` : ""}
  </div>`;
}

// Aulas de cada dia da semana no semestre, comparadas ao exigido para o curso.
function weekdayCard(course, semester) {
  const title = `<strong>${course} - ${semester}º semestre por dia da semana</strong>`;
  const bounds = getSemesterBoundaries(course, semester);
  if (!bounds.start || bounds.start === bounds.end) {
    return `<div class="validation-card">${title}<p>Aparece quando o início e o fim das aulas estiverem cadastrados.</p></div>`;
  }
  const distribution = calendarRules.weekdayDistribution(countingEvents(), course, semester);
  const counts = {
    ...Object.fromEntries(distribution.outside.map((item) => [item.weekday, item.count])),
    ...Object.fromEntries(distribution.days.map((item) => [item.weekday, item.count])),
  };
  const wrong = distribution.days.filter((item) => item.diff).length + distribution.outside.length;
  const names = (list) => list.map((day) => calendarRules.weekdayShort[day]).join(", ");
  const required = courseRules[course].requiredDaysPerSemester;
  const lines = [wrong ? `${wrong} dia(s) da semana fora de ${distribution.label}.` : `Balanceado: ${distribution.label} de cada dia.`];
  if (distribution.removeFrom.length) lines.push(`Para fechar ${required}, tire ${distribution.excess} dia(s) entre: ${names(distribution.removeFrom)}.`);
  if (distribution.addTo.length) lines.push(`Para fechar ${required}, acrescente ${-distribution.excess} dia(s) com aulas de: ${names(distribution.addTo)}.`);
  const text = lines.join(" ");
  return `<div class="validation-card">
    ${title}
    ${weekdayTable([{ label: "Aulas", weekdays: courseRules[course].allowedWeekdays, counts, min: distribution.min, max: distribution.max }])}
    <p>${text}</p>
  </div>`;
}

function countSchoolDays() {
  const byCourse = Object.fromEntries(
    Object.keys(courseRules).map((course) => [course, semesters.map((semester) => countCourseSchoolDays(course, semester))]),
  );
  return { byCourse };
}

// Eventos que entram na contagem: os do campus escolhido, ou só a base quando "Todos os campi".
function countingEvents(campus = currentCampus()) {
  if (campus === allCampuses) return year().events.filter((event) => !event.campus);
  return scopedCampusEvents(false, campus);
}

function countCourseSchoolDays(course, semester, campus = currentCampus()) {
  const result = calendarRules.countCourseSchoolDays(countingEvents(campus), course, semester);
  return {
    ...result,
    periodLabel: result.start
      ? `Período analisado: ${formatDate(result.start)} a ${formatDate(result.end)}.`
      : `Cadastre início e fim das aulas de ${course.toLowerCase()} do ${semester}º semestre.`,
  };
}

function courseSchoolDates(course) {
  return calendarRules.courseSchoolDates(countingEvents(), course);
}

function getSemesterBoundaries(course, semester, campus = currentCampus()) {
  return calendarRules.semesterBoundaries(countingEvents(campus), course, semester);
}

function maxDate(firstDate, secondDate) {
  if (!firstDate) return secondDate;
  if (!secondDate) return firstDate;
  return firstDate > secondDate ? firstDate : secondDate;
}

function minDate(firstDate, secondDate) {
  if (!firstDate) return secondDate;
  if (!secondDate) return firstDate;
  return firstDate < secondDate ? firstDate : secondDate;
}

function formatDate(date) {
  return date.split("-").reverse().join("/");
}

function renderApproval() {
  document.getElementById("approvalTitle").textContent = `Fluxo do calendário ${academicYearLabel()}`;
  const shown = visibleCampuses();
  const council = relatorCouncil();

  // Quantos campi há em cada etapa.
  const counts = Object.fromEntries(flow.order.map((key) => [key, shown.filter((campus) => statusKey(campus) === key).length]));
  document.getElementById("flowSteps").innerHTML = flow.order
    .map((key) => {
      const config = flow.statuses[key];
      return `<li class="${counts[key] ? "has" : ""}"><strong>${counts[key]}</strong><span>${escapeHtml(config.label)}</span><small>${escapeHtml(config.sector ? flow.sectors[config.sector] : "Concluído")}</small></li>`;
    })
    .join("");

  document.getElementById("flowHint").textContent = !year().basePublished
    ? "Publique o calendário base para que os campi possam montar e enviar os calendários."
    : "Campus monta e envia → Reitoria analisa e envia todos ao relator do COEPE → correções vão direto ao campus, que reenvia ao mesmo relator → Reitoria envia ao relator do CONSUP → Ascom publica no site.";

  document.getElementById("councilPanels").innerHTML = state.role === "CAMPUS" ? "" : Object.keys(flow.councils).map(councilPanel).join("");

  document.getElementById("approvalRows").innerHTML = shown
    .map((campus) => {
      const item = year().campusStatus[campus];
      const key = flow.keyOf(item.status);
      const actions = [];
      if (can("approve-calendar") && key === "REITORIA") {
        actions.push(`<button data-action="return-campus" data-campus="${campus}">Devolver ao campus</button>`);
      }
      const reviewCouncil = flow.statuses[key]?.council;
      const isReview = reviewCouncil && flow.councils[reviewCouncil].review === key;
      if (isReview && (council === reviewCouncil || state.role === "ADMIN")) {
        actions.push(`<button class="primary" data-action="council-approve" data-campus="${campus}">Aprovar</button>`);
        actions.push(`<button data-action="council-fix" data-campus="${campus}">Pedir correção</button>`);
      }
      if (can("publish-campus") && key === "ASCOM") {
        actions.push(`<button class="primary" data-action="publish-campus" data-campus="${campus}">Publicar</button>`);
      }
      if (state.role === "ADMIN" && !editableStatuses.includes(item.status)) {
        actions.push(`<button data-action="reopen-campus" data-campus="${campus}">Reabrir</button>`);
      }
      if (can("view-all-campi")) actions.push(`<button data-action="select-campus" data-campus="${campus}">Ver calendário</button>`);
      actions.push(`<button data-action="history" data-campus="${campus}">Histórico</button>`);
      return `<tr>
        <td>${campus}</td>
        <td><span class="tag ${statusClass(item.status)}">${escapeHtml(item.status)}</span></td>
        <td>${escapeHtml(flow.sectorOf(item.status))}</td>
        <td class="deadline ${deadlineClass(item.deadline)}">${escapeHtml(item.deadline ? deadlineLabel(item.deadline) : "-")}</td>
        <td>${escapeHtml(item.submittedAt ? formatDateTime(item.submittedAt) : "-")}</td>
        <td>${escapeHtml(item.reason || "-")}</td>
        <td><div class="actions">${actions.join("")}</div></td>
      </tr>`;
    })
    .join("");
}

// Painel de cada conselho: relator, prazo e o que a Reitoria (ou o relator) pode fazer agora.
function councilPanel(council) {
  const config = flow.councils[council];
  const review = year().councils?.[council];
  const fromLabel = flow.statuses[config.from].label;
  const ready = campuses.filter((campus) => statusKey(campus) === config.from).length;
  const inReview = campuses.filter((campus) => statusKey(campus) === config.review).length;
  const inFix = campuses.filter((campus) => statusKey(campus) === config.fix).length;
  const lines = [];
  const actions = [];
  if (review) {
    if (review.relatorEmail) lines.push(`Relator: <strong>${escapeHtml(review.relatorEmail)}</strong>`);
    lines.push(`Prazo da análise: <span class="deadline ${deadlineClass(review.deadline)}">${escapeHtml(deadlineLabel(review.deadline))}</span>`);
    lines.push(`${inReview} com o relator · ${inFix} em correção no campus`);
  } else {
    lines.push(`Ainda não enviado. ${ready} de ${campuses.length} campi em "${escapeHtml(fromLabel)}".`);
  }
  if (can("approve-calendar")) {
    if (!review) {
      const allReady = ready === campuses.length;
      actions.push(`<button class="primary" data-action="send-council" data-council="${council}" ${allReady ? "" : "disabled"} title="${allReady ? "" : `Todos os campi precisam estar em ${escapeHtml(fromLabel)}`}">Enviar todos ao relator do ${config.label}</button>`);
    } else if (ready) {
      // Campi que ficaram para trás (reabertos) seguem para o mesmo conselho.
      actions.push(`<button class="primary" data-action="send-council" data-council="${council}">Enviar ao relator os ${ready} campus(i) prontos</button>`);
    }
    if (review && (inReview || inFix)) actions.push(`<button data-action="extend-council" data-council="${council}">Prorrogar prazo</button>`);
  }
  if (relatorCouncil() === council && inReview) {
    actions.push(`<button class="primary" data-action="council-approve-all" data-council="${council}">Aprovar os ${inReview} campi pendentes</button>`);
  }
  return `<section class="panel council-panel">
    <h3>${config.label}</h3>
    ${lines.map((line) => `<p>${line}</p>`).join("")}
    ${actions.length ? `<div class="actions">${actions.join("")}</div>` : ""}
  </section>`;
}

function csvCell(value) {
  let text = String(value ?? "");
  // Impede que o Excel interprete o texto como fórmula (injeção de CSV).
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadCsv() {
  const label = academicYearLabel();
  const rows = [["Ano letivo", "Campus", "Tipo", "Título", "Início", "Fim", "Dia de reposição", "Curso", "Semestre", "Conta como dia letivo", "Com aulas de", "Origem"]];
  scopedCampusEvents(false)
    .slice()
    .sort((first, second) => first.start.localeCompare(second.start))
    .forEach((item) => {
      rows.push([
        label,
        item.campus || allCampuses,
        item.type,
        item.title,
        formatDate(item.start),
        formatDate(item.end),
        item.swapDate ? formatDate(item.swapDate) : "",
        item.course || "Todos",
        item.semester ? `${item.semester}º` : "",
        item.affectsSchoolDay ? "Sim" : "Não",
        item.classesOf ? calendarRules.weekdayNames[item.classesOf] : "",
        item.scope === "REITORIA" ? "Reitoria" : "Campus",
      ]);
    });
  // BOM + ponto e vírgula: formato que o Excel em português abre direto.
  const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(";")).join("\r\n")}`;
  const campus = currentCampus();
  const suffix = campus === allCampuses ? "" : `-${campus.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, "-").toLowerCase()}`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = `calendario-${label.replace("/", "-")}${suffix}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  document.getElementById("reportOutput").innerHTML = `<p class="hint">Planilha <strong>${escapeHtml(link.download)}</strong> gerada com ${rows.length - 1} evento(s).</p>`;
}

function renderComparison() {
  const columns = Object.keys(courseRules).flatMap((course) => semesters.map((semester) => ({ course, semester })));
  const header = ["Campus", "Status", ...columns.map(({ course, semester }) => `${course} ${semester}º`), "Eventos do campus"];
  const rows = campuses.map((campus) => {
    const status = year().campusStatus[campus]?.status;
    const counts = columns.map(({ course, semester }) => {
      const total = countCourseSchoolDays(course, semester, campus).total;
      const required = courseRules[course].requiredDaysPerSemester;
      return `<td class="${total === required ? "count-ok" : "count-off"}" title="Exigido: ${required}">${total}</td>`;
    });
    const localEvents = year().events.filter((item) => item.campus === campus).length;
    return `<tr><td>${campus}</td><td><span class="tag ${statusClass(status)}">${status}</span></td>${counts.join("")}<td>${localEvents}</td></tr>`;
  });
  document.getElementById("reportOutput").innerHTML = `
    <p class="hint">Dias letivos por semestre em ${academicYearLabel()}. Em vermelho, os valores diferentes de ${courseRules.Técnico.requiredDaysPerSemester}.</p>
    <div class="table-scroll">
      <table class="compare-table">
        <thead><tr>${header.map((title) => `<th>${title}</th>`).join("")}</tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table>
    </div>`;
}

// Calendário no formato oficial do IFMS, numa aba própria pronta para salvar em PDF.
function openOfficialPrint() {
  const campus = currentCampus();
  const query = new URLSearchParams({ ano: year().id });
  if (campus !== allCampuses) query.set("campus", campus);
  window.open(`/impressao?${query}`, "_blank", "noopener");
}

function printAnnual() {
  document.getElementById("printSubtitle").textContent =
    `${scopeLabel()} · Período letivo ${formatDate(year().calendar.start)} a ${formatDate(year().calendar.end)} · Gerado em ${nowLabel()} por ${currentUser.email}`;
  showView("annual");
  window.print();
}

function renderAudit() {
  document.getElementById("auditRows").innerHTML =
    auditEntries
      .map((entry) => {
        const yearText = entry.yearStart ? ` [${academicYearLabel({ start: entry.yearStart, end: entry.yearEnd })}]` : "";
        const cells = [entry.user, formatDateTime(entry.at), `${entry.action}${yearText}`, entry.oldValue, entry.newValue];
        return `<tr>${cells.map((value) => `<td>${escapeHtml(value)}</td>`).join("")}</tr>`;
      })
      .join("") || '<tr><td colspan="5" class="empty">Nenhum registro.</td></tr>';
}

function renderUsers() {
  const userCampus = document.getElementById("userCampus");
  if (!userCampus.options.length) {
    userCampus.innerHTML = '<option value="">Selecione o campus</option>' + campuses.map((campus) => `<option>${campus}</option>`).join("");
  }
  document.getElementById("userRows").innerHTML = users
    .map((user) => `<tr>
      <td>${escapeHtml(user.email)}</td>
      <td>${escapeHtml(roles[user.role]?.label ?? user.role)}</td>
      <td>${escapeHtml(user.campus || (user.accessUntil ? `até ${formatDate(user.accessUntil)}` : "-"))}</td>
      <td>${escapeHtml(formatDateTime(user.createdAt))}</td>
      <td>${escapeHtml(user.createdBy)}</td>
      <td><div class="actions">
        <button data-action="edit-user" data-email="${escapeHtml(user.email)}">Editar</button>
        <button data-action="remove-user" data-email="${escapeHtml(user.email)}">Remover</button>
      </div></td>
    </tr>`)
    .join("") || '<tr><td colspan="6" class="empty">Nenhum usuário cadastrado.</td></tr>';
  renderOutbox();
}

// Caixa de saída: avisos gerados a cada movimentação do fluxo.
let outbox = null;

async function loadOutbox() {
  outbox = can("manage-admin") ? await api("/api/admin/notifications").catch(() => null) : null;
  renderOutbox();
}

function renderOutbox() {
  const rows = document.getElementById("outboxRows");
  const hint = document.getElementById("outboxHint");
  if (!outbox) {
    rows.innerHTML = "";
    hint.textContent = "";
    return;
  }
  const pending = outbox.messages.filter((message) => message.status === "pendente").length;
  hint.textContent = outbox.transport
    ? `Envio configurado (${outbox.transport}). Mensagens pendentes: ${pending}.`
    : `O envio de e-mails ainda não está configurado (MAIL_TRANSPORT): as mensagens ficam guardadas aqui. Pendentes: ${pending}.`;
  const labels = { pendente: "Pendente", enviado: "Enviado", erro: "Erro" };
  rows.innerHTML =
    outbox.messages
      .map(
        (message) => `<tr>
      <td>${escapeHtml(formatDateTime(message.createdAt))}</td>
      <td>${escapeHtml(message.to)}</td>
      <td>${escapeHtml(flow.sectors[message.sector] || message.sector)}</td>
      <td><details><summary>${escapeHtml(message.subject)}</summary><pre class="mail-body">${escapeHtml(message.body)}</pre></details></td>
      <td><span class="tag ${message.status === "enviado" ? "approved" : message.status === "erro" ? "rejected" : "pending"}" title="${escapeHtml(message.error)}">${labels[message.status] || escapeHtml(message.status)}</span></td>
    </tr>`,
      )
      .join("") || '<tr><td colspan="5" class="empty">Nenhum aviso gerado ainda.</td></tr>';
}

function formatDateTime(sqliteDate) {
  return new Date(`${sqliteDate.replace(" ", "T")}Z`).toLocaleString("pt-BR");
}

async function loadUsers() {
  try {
    users = await api("/api/users");
    renderUsers();
  } catch (error) {
    showToast(error.message);
  }
}

function updateUserCampusField() {
  const role = document.getElementById("userRole").value;
  const isCampus = role === "CAMPUS";
  const select = document.getElementById("userCampus");
  document.getElementById("userCampusField").hidden = !isCampus;
  select.required = isCampus;
  if (!isCampus) select.value = "";
  const isRelator = role === "RELATOR";
  document.getElementById("userAccessField").hidden = !isRelator;
  document.getElementById("userAccessUntil").required = isRelator;
}

function resetUserForm() {
  document.getElementById("userForm").reset();
  document.getElementById("editingUserEmail").value = "";
  document.getElementById("saveUserButton").textContent = "Adicionar usuário";
  document.getElementById("cancelUserEdit").hidden = true;
  updateUserCampusField();
}

function editUser(email) {
  const user = users.find((item) => item.email === email);
  if (!user) return;
  document.getElementById("editingUserEmail").value = user.email;
  document.getElementById("userEmail").value = user.email;
  document.getElementById("userRole").value = user.role;
  updateUserCampusField();
  document.getElementById("userCampus").value = user.campus || "";
  document.getElementById("userAccessUntil").value = user.accessUntil || "";
  document.getElementById("saveUserButton").textContent = "Salvar alterações";
  document.getElementById("cancelUserEdit").hidden = false;
  document.getElementById("userEmail").focus();
}

async function saveUserFromForm(event) {
  event.preventDefault();
  if (!can("manage-admin")) return;
  const editingEmail = document.getElementById("editingUserEmail").value;
  const role = document.getElementById("userRole").value;
  const body = {
    email: document.getElementById("userEmail").value,
    role,
    campus: role === "CAMPUS" ? document.getElementById("userCampus").value : null,
    accessUntil: role === "RELATOR" ? document.getElementById("userAccessUntil").value : null,
  };
  try {
    if (editingEmail) {
      await api(`/api/users/${encodeURIComponent(editingEmail)}`, { method: "PUT", body });
      showToast("Usuário atualizado.");
    } else {
      await api("/api/users", { method: "POST", body });
      showToast("Usuário cadastrado.");
    }
  } catch (error) {
    showToast(error.message);
    return;
  }
  resetUserForm();
  if (editingEmail === currentUser.email) {
    applyUser(await api("/api/me"));
    if (!can("manage-admin")) return;
  }
  await loadUsers();
  await loadAudit();
  render();
}

async function removeUser(email) {
  const user = users.find((item) => item.email === email);
  if (!user) return;
  if (!confirm(`Remover o acesso de ${email}?`)) return;
  try {
    await api(`/api/users/${encodeURIComponent(email)}`, { method: "DELETE", body: {} });
  } catch (error) {
    showToast(error.message);
    return;
  }
  if (document.getElementById("editingUserEmail").value === email) resetUserForm();
  if (email === currentUser.email) {
    showLogin("Seu acesso foi removido.");
    return;
  }
  await loadUsers();
  await loadAudit();
  render();
  showToast("Usuário removido.");
}

function statusClass(status) {
  if (status === "Base publicada") return "approved";
  const key = flow.keyOf(status);
  if (key === "PUBLISHED") return "approved";
  if (key === "RETURNED" || key === "COEPE_FIX" || key === "CONSUP_FIX") return "rejected";
  if (key === "EDITING") return "pending";
  return "progress";
}

function setEventDateBounds() {
  ["eventStart", "eventEnd", "eventSwapDate"].forEach((id) => {
    const input = document.getElementById(id);
    input.min = year().calendar.start;
    input.max = year().calendar.end;
  });
}

function fillEventCampusField(scope, value) {
  const field = document.getElementById("eventCampusField");
  field.hidden = state.role === "CAMPUS";
  if (field.hidden) return;
  const options = scope === "REITORIA" ? [["", allCampuses], ...campuses.map((campus) => [campus, campus])] : campuses.map((campus) => [campus, campus]);
  const select = document.getElementById("eventCampus");
  select.innerHTML = options.map(([optionValue, label]) => `<option value="${optionValue}">${label}</option>`).join("");
  select.value = value;
}

const weekdayNames = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function withWeekday(isoDate) {
  return `${formatDate(isoDate)} (${weekdayNames[calendarRules.weekday(isoDate)]})`;
}

function eventDates(event) {
  if (event.swapDate) return `${withWeekday(event.start)} → ${withWeekday(event.swapDate)}`;
  return event.start === event.end ? withWeekday(event.start) : `${withWeekday(event.start)} a ${withWeekday(event.end)}`;
}

function normalizeText(value) {
  return String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// Tela "Eventos": todos os eventos do ano em tabela, com busca e filtro.
function renderEvents() {
  const typeSelect = document.getElementById("eventListType");
  const selectedType = typeSelect.value || "Todos";
  typeSelect.innerHTML = '<option value="Todos">Todos os tipos</option>' + Object.keys(eventTypes).map((type) => `<option>${type}</option>`).join("");
  typeSelect.value = selectedType;
  const search = normalizeText(document.getElementById("eventSearch").value.trim());
  const all = scopedCampusEvents(false);
  const list = all
    .filter((event) => (selectedType === "Todos" || event.type === selectedType) && (!search || normalizeText(event.title).includes(search)))
    .sort((first, second) => first.start.localeCompare(second.start) || first.title.localeCompare(second.title));
  document.getElementById("eventsTitle").textContent = `Eventos ${academicYearLabel()}`;
  document.getElementById("eventsCount").textContent = `${list.length} de ${all.length} evento(s) · ${scopeLabel()}`;
  document.getElementById("eventRows").innerHTML =
    list
      .map((event) => {
        const actions = canEditEvent(event)
          ? `<button data-action="edit-event" data-event-id="${escapeHtml(event.id)}">Editar</button><button data-action="remove-event" data-event-id="${escapeHtml(event.id)}">Remover</button>`
          : "-";
        return `<tr>
          <td>${escapeHtml(eventDates(event))}</td>
          <td><span class="swatch" style="background:${escapeHtml(event.color)}"></span> ${escapeHtml(event.type)}${event.semester ? ` (${event.semester}º sem.)` : ""}</td>
          <td>${escapeHtml(event.title)}</td>
          <td>${escapeHtml(event.campus || allCampuses)}</td>
          <td>${escapeHtml(event.course || "Todos")}</td>
          <td>${event.scope === "REITORIA" ? "Reitoria" : "Campus"}</td>
          <td><div class="actions">${actions}</div></td>
        </tr>`;
      })
      .join("") || '<tr><td colspan="7" class="empty">Nenhum evento encontrado.</td></tr>';
}

// Avisos de conferência. Em "Todos os campi", confere só a base.
function reviewEvents() {
  return currentCampus() === allCampuses ? year().events.filter((event) => !event.campus) : scopedCampusEvents(false);
}

function warningItems(warnings) {
  return warnings.length
    ? warnings.map((text) => `<li>${escapeHtml(text)}</li>`).join("")
    : '<li class="ok">Nenhum ponto de atenção encontrado.</li>';
}

function renderReviewWarnings() {
  document.getElementById("reviewWarningsHint").textContent =
    currentCampus() === allCampuses
      ? "Conferindo a base (eventos para todos os campi). Selecione um campus no topo para conferir o calendário dele."
      : `Conferindo o calendário de ${currentCampus()}.`;
  document.getElementById("reviewWarnings").innerHTML = warningItems(calendarRules.reviewWarnings(reviewEvents()));
}

function openHistory(campus) {
  const item = year().campusStatus[campus];
  if (!item) return;
  document.getElementById("historyTitle").textContent = `Histórico de ${campus} · ${academicYearLabel()}`;
  document.getElementById("historyRows").innerHTML =
    [...item.history]
      .reverse()
      .map((entry) => `<tr>
        <td>${escapeHtml(formatDateTime(entry.at))}</td>
        <td><span class="tag ${statusClass(entry.status)}">${escapeHtml(entry.status)}</span></td>
        <td>${escapeHtml(entry.by)}</td>
        <td>${escapeHtml(entry.reason || "-")}</td>
      </tr>`)
      .join("") || '<tr><td colspan="4" class="empty">Nenhuma mudança de status registrada ainda.</td></tr>';
  document.getElementById("historyDialog").showModal();
}

function dayList(entries, emptyText) {
  if (!entries.length) return `<p class="hint">${emptyText}</p>`;
  return `<div class="table-scroll"><table><thead><tr><th>Data</th><th>Motivo</th></tr></thead><tbody>${entries
    .slice()
    .sort((first, second) => first.date.localeCompare(second.date))
    .map(({ date, event }) => `<tr><td>${escapeHtml(withWeekday(date))}</td><td>${escapeHtml(event.title)} <small>(${escapeHtml(event.type)}${event.campus ? ` · ${escapeHtml(event.campus)}` : ""})</small></td></tr>`)
    .join("")}</tbody></table></div>`;
}

// Mostra de onde vem o total: dias do período, o que foi descontado e o que foi acrescentado.
function openCountDetail(course, semester) {
  const result = countCourseSchoolDays(course, semester);
  const required = courseRules[course].requiredDaysPerSemester;
  document.getElementById("countTitle").textContent = `${course} · ${semester}º semestre · ${scopeLabel()}`;
  if (!result.start) {
    document.getElementById("countBody").innerHTML = `<p class="hint">${escapeHtml(result.periodLabel)}</p>`;
    document.getElementById("countDialog").showModal();
    return;
  }
  const allowed = courseRules[course].allowedWeekdays.map((day) => weekdayNames[day]).join(", ");
  const byMonth = {};
  [...result.dates].forEach((date) => (byMonth[date.slice(0, 7)] = (byMonth[date.slice(0, 7)] || 0) + 1));
  const monthRows = Object.entries(byMonth)
    .sort()
    .map(([key, total]) => `<tr><td>${monthNames[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}</td><td>${total}</td></tr>`)
    .join("");
  const diff = result.total - required;
  document.getElementById("countBody").innerHTML = `
    <dl class="count-summary">
      <dt>Período das aulas</dt><dd>${formatDate(result.start)} a ${formatDate(result.end)}</dd>
      <dt>Dias da semana que contam</dt><dd>${allowed}</dd>
      <dt>Dias no período</dt><dd>${result.base}</dd>
      <dt>Descontados</dt><dd>− ${result.removed.length}</dd>
      <dt>Acrescentados</dt><dd>+ ${result.added.length}</dd>
      <dt>Total</dt><dd class="${diff === 0 ? "count-ok" : "count-off"}">${result.total} de ${required}${diff ? ` (${diff > 0 ? "sobram" : "faltam"} ${Math.abs(diff)})` : ""}</dd>
    </dl>
    <h3>Dias descontados</h3>
    ${dayList(result.removed, "Nenhum dia descontado.")}
    <h3>Dias acrescentados</h3>
    ${dayList(result.added, "Nenhum dia acrescentado.")}
    <h3>Dias letivos por mês</h3>
    <div class="table-scroll"><table><thead><tr><th>Mês</th><th>Dias letivos</th></tr></thead><tbody>${monthRows}</tbody></table></div>`;
  document.getElementById("countDialog").showModal();
}

// --- Importação de planilha ---
let importRows = [];

function downloadFile(name, content, type) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function openImportDialog() {
  if (isFinalPublished()) {
    showToast("Todos os campi estão publicados: o ano está travado. Só o Administrador reabre um campus, na tela Fluxo.");
    return;
  }
  if (state.role === "CAMPUS" && !campusCanEdit(state.userCampus)) {
    showToast(year().basePublished ? "O calendário do campus não está em edição." : "Aguarde a Reitoria publicar o calendário base.");
    return;
  }
  importRows = [];
  document.getElementById("importFile").value = "";
  document.getElementById("importSummary").hidden = true;
  document.getElementById("importPreview").hidden = true;
  document.getElementById("importSubmit").disabled = true;
  document.getElementById("importSubmit").textContent = "Importar";
  document.getElementById("importDialog").showModal();
}

// Além das regras da planilha, antecipa as permissões que o servidor vai conferir.
function permissionProblem(event) {
  const config = eventTypes[event.type];
  if (!config) return "";
  if (config.scope === "REITORIA") {
    if (!can("reitoria-events")) return "só a Reitoria inclui eventos da base";
    if (year().basePublished) return "a base já foi publicada";
  } else if (state.role === "REITORIA" && !config.addableByReitoria) {
    return "no calendário do campus, a Reitoria inclui só feriado municipal e ajuste de horário";
  }
  return "";
}

async function readImportFile() {
  const file = document.getElementById("importFile").files[0];
  if (!file) return;
  const summary = document.getElementById("importSummary");
  const text = await file.text();
  const result = calendarImport.rowsToEvents(calendarImport.parseCsv(text), {
    eventTypes,
    boundaryTypes,
    campuses,
    courses: Object.keys(courseRules),
    calendar: year().calendar,
    role: state.role,
    userCampus: state.userCampus,
    existing: year().events,
  });
  summary.hidden = false;
  if (result.problems.length) {
    summary.className = "notice warning";
    summary.textContent = result.problems.join(" ");
    document.getElementById("importPreview").hidden = true;
    document.getElementById("importSubmit").disabled = true;
    return;
  }
  importRows = result.events.map((row) => {
    const extra = row.errors.length ? "" : permissionProblem(row.event);
    return { ...row, errors: extra ? [...row.errors, extra] : row.errors };
  });
  renderImportPreview();
}

function renderImportPreview() {
  const valid = importRows.filter((row) => !row.errors.length && !row.duplicate && !row.repeated).length;
  const invalid = importRows.filter((row) => row.errors.length).length;
  const skipped = importRows.length - valid - invalid;
  document.getElementById("importRows").innerHTML = importRows
    .map((row, index) => {
      const ok = !row.errors.length && !row.duplicate && !row.repeated;
      const status = row.errors.length
        ? `<span class="import-error">${escapeHtml(row.errors.join("; "))}</span>`
        : row.duplicate ? "Já existe no ano" : row.repeated ? "Repetido na planilha" : '<span class="import-ok">Pronto</span>';
      const date = row.event.start ? formatDate(row.event.start) + (row.event.end && row.event.end !== row.event.start ? ` a ${formatDate(row.event.end)}` : "") : "-";
      return `<tr class="${ok ? "" : "muted-row"}">
        <td><input type="checkbox" data-import="${index}" ${ok ? "checked" : "disabled"} aria-label="Importar linha ${row.line}" /></td>
        <td>${row.line}</td>
        <td>${escapeHtml(date)}</td>
        <td>${escapeHtml(row.event.type || "-")}</td>
        <td>${escapeHtml(row.event.title)}</td>
        <td>${escapeHtml(row.event.campus || allCampuses)}</td>
        <td>${status}</td>
      </tr>`;
    })
    .join("");
  const summary = document.getElementById("importSummary");
  summary.className = invalid ? "notice warning" : "notice";
  summary.textContent = `${importRows.length} linha(s): ${valid} pronta(s) para importar` +
    (invalid ? `, ${invalid} com erro (corrija na planilha e escolha o arquivo de novo)` : "") +
    (skipped ? `, ${skipped} já existente(s) ou repetida(s)` : "") + ".";
  document.getElementById("importPreview").hidden = false;
  updateImportButton();
}

function updateImportButton() {
  const selected = document.querySelectorAll("#importRows input[data-import]:checked").length;
  const button = document.getElementById("importSubmit");
  button.disabled = selected === 0 || selected > 500;
  button.textContent = selected > 500 ? "Máximo de 500 eventos por vez" : `Importar ${selected} evento(s)`;
}

async function importEvents(event) {
  event.preventDefault();
  const selected = [...document.querySelectorAll("#importRows input[data-import]:checked")].map((input) => importRows[Number(input.dataset.import)].event);
  if (!selected.length) return;
  const saved = await mutate("events/batch", { body: { events: selected } });
  if (!saved) return;
  document.getElementById("importDialog").close();
  showToast(withReopenNotice(saved, `${selected.length} evento(s) importado(s).`));
}

let holidaySuggestions = [];

function openHolidayDialog() {
  if (year().basePublished) {
    showToast("A base já foi publicada: os feriados nacionais precisavam ser incluídos antes.");
    return;
  }
  holidaySuggestions = calendarRules.holidaysInPeriod(year().calendar.start, year().calendar.end);
  const exists = (holiday) => year().events.some((event) => !event.campus && event.start === holiday.date && event.type === holiday.type);
  document.getElementById("holidayRows").innerHTML = holidaySuggestions
    .map((holiday, index) => {
      const already = exists(holiday);
      return `<tr class="${already ? "muted-row" : ""}">
        <td><input type="checkbox" data-holiday="${index}" ${already ? "" : "checked"} aria-label="Incluir ${escapeHtml(holiday.title)}" /></td>
        <td>${formatDate(holiday.date)}</td>
        <td>${weekdayNames[calendarRules.weekday(holiday.date)]}</td>
        <td>${escapeHtml(holiday.title)}${already ? ' <small>(já cadastrado)</small>' : ""}</td>
        <td>${escapeHtml(holiday.type)}</td>
      </tr>`;
    })
    .join("");
  document.getElementById("holidayDialog").showModal();
}

async function addHolidays(event) {
  event.preventDefault();
  const selected = [...document.querySelectorAll("#holidayRows input[data-holiday]:checked")].map((input) => holidaySuggestions[Number(input.dataset.holiday)]);
  if (!selected.length) {
    showToast("Selecione ao menos um feriado.");
    return;
  }
  const events = selected.map((holiday) => ({ type: holiday.type, title: holiday.title, start: holiday.date, end: holiday.date, course: "", campus: "" }));
  if (!(await mutate("events/batch", { body: { events } }))) return;
  document.getElementById("holidayDialog").close();
  showToast(`${events.length} feriado(s) incluído(s) na base.`);
}

// Tipos oferecidos no diálogo: "CAMPUS" para o calendário do campus; "REITORIA" para a base
// (só enquanto não publicada) mais os tipos do campus que a Reitoria também inclui (feriado municipal).
function dialogTypes(mode) {
  return Object.entries(eventTypes)
    .filter(([, config]) => {
      if (mode === "CAMPUS") return config.scope === "CAMPUS";
      if (config.scope === "REITORIA") return !year().basePublished;
      return Boolean(config.addableByReitoria);
    })
    .map(([type]) => type);
}

function fallbackCampus(scope) {
  const campus = currentCampus();
  if (campus !== allCampuses) return campus;
  return scope === "REITORIA" ? "" : campuses[0];
}

// O campo Campus depende do tipo: eventos da base podem valer para todos os campi.
function syncEventCampusField(value) {
  const scope = eventTypes[document.getElementById("eventType").value]?.scope || "REITORIA";
  document.getElementById("eventScope").value = scope;
  const select = document.getElementById("eventCampus");
  const wanted = value ?? select.value;
  fillEventCampusField(scope, wanted);
  if (state.role !== "CAMPUS" && select.value !== wanted) select.value = fallbackCampus(scope);
}

function openEventDialog(mode, date = year().calendar.start) {
  if (isFinalPublished()) {
    showToast("Todos os campi estão publicados: o ano está travado. Só o Administrador reabre um campus, na tela Fluxo.");
    return;
  }
  if (mode === "CAMPUS" && state.role === "CAMPUS" && !campusCanEdit(state.userCampus)) {
    showToast(year().basePublished ? "O calendário do campus não está em edição." : "Aguarde a Reitoria publicar o calendário base.");
    return;
  }
  const types = dialogTypes(mode);
  document.getElementById("eventType").innerHTML = types.map((type) => `<option value="${type}">${type}</option>`).join("");
  document.getElementById("editingEventId").value = "";
  const onlyMunicipal = mode === "REITORIA" && year().basePublished;
  document.getElementById("eventDialogTitle").textContent =
    mode === "CAMPUS" ? "Novo evento do campus" : onlyMunicipal ? "Incluir feriado municipal" : "Incluir evento da Reitoria";
  syncEventCampusField(fallbackCampus(eventTypes[types[0]].scope));
  document.getElementById("eventTitle").value = "";
  document.getElementById("eventSwapDate").value = "";
  document.getElementById("eventClassesOf").value = "";
  setEventDateBounds();
  document.getElementById("eventStart").value = date;
  document.getElementById("eventEnd").value = date;
  document.querySelector('input[name="eventDateMode"][value="single"]').checked = true;
  updateDateMode();
  document.getElementById("eventCourse").value = "";
  document.getElementById("eventAffectsSchoolDay").checked = false;
  document.getElementById("eventSemester").value = String(guessSemester(date));
  updateSchoolDayCheckbox();
  updateReopenHint();
  document.getElementById("eventDialog").showModal();
}

function openEditEventDialog(eventId) {
  const event = year().events.find((item) => item.id === eventId);
  if (!event || !canEditEvent(event)) return;
  const types = Object.entries(eventTypes).filter(([, config]) => config.scope === event.scope).map(([type]) => type);
  document.getElementById("eventType").innerHTML = types.map((type) => `<option value="${type}">${type}</option>`).join("");
  document.getElementById("editingEventId").value = event.id;
  document.getElementById("eventDialogTitle").textContent = "Editar evento";
  document.getElementById("eventType").value = event.type;
  syncEventCampusField(event.campus);
  document.getElementById("eventTitle").value = event.title;
  document.getElementById("eventSwapDate").value = event.swapDate || "";
  document.getElementById("eventClassesOf").value = event.classesOf ? String(event.classesOf) : "";
  setEventDateBounds();
  document.getElementById("eventStart").value = event.start;
  document.getElementById("eventEnd").value = event.end;
  document.querySelector(`input[name="eventDateMode"][value="${event.start === event.end ? "single" : "range"}"]`).checked = true;
  updateDateMode();
  document.getElementById("eventCourse").value = event.course;
  document.getElementById("eventAffectsSchoolDay").checked = event.affectsSchoolDay;
  document.getElementById("eventSemester").value = String(event.semester || 1);
  updateSchoolDayCheckbox();
  updateReopenHint();
  document.getElementById("eventDialog").showModal();
}

// Envia uma alteração do ano letivo ao servidor e redesenha com a resposta dele.
async function mutate(path, options = {}) {
  try {
    const data = await api(`/api/years/${encodeURIComponent(year().id)}/${path}`, { method: "POST", body: {}, ...options });
    if (data.year) currentYear = decorateYear(data.year);
    await loadAudit();
    if (can("manage-admin")) await loadOutbox();
    render();
    return data;
  } catch (error) {
    showToast(error.message);
    await refreshYear().catch(() => {});
    render();
    return null;
  }
}

function eventBody(event, overrides = {}) {
  const { type, title, start, end, course, semester, affectsSchoolDay, campus, swapDate, classesOf } = { ...event, ...overrides };
  return { type, title, start, end, course, semester, affectsSchoolDay, campus, swapDate, classesOf };
}

function withReopenNotice(result, message) {
  const reopened = result?.reopened || [];
  return reopened.length ? `${message} ${reopened.join(", ")} foi devolvido ao campus para revisar a mudança.` : message;
}

async function addEventFromForm(event) {
  event.preventDefault();
  if (isFinalPublished()) return;
  const editingEventId = document.getElementById("editingEventId").value;
  const start = document.getElementById("eventStart").value;
  const dateMode = document.querySelector('input[name="eventDateMode"]:checked').value;
  const end = dateMode === "single" ? start : document.getElementById("eventEnd").value;
  if (end < start || !isInAcademicPeriod(start) || !isInAcademicPeriod(end)) {
    showToast("Verifique as datas dentro do período acadêmico.");
    return;
  }
  const isSwap = Boolean(eventTypes[document.getElementById("eventType").value]?.swap);
  const swapDate = isSwap ? document.getElementById("eventSwapDate").value : null;
  if (isSwap && (!swapDate || swapDate === start || !isInAcademicPeriod(swapDate))) {
    showToast("Na troca, informe um dia de reposição diferente e dentro do período acadêmico.");
    return;
  }
  const body = {
    swapDate,
    type: document.getElementById("eventType").value,
    title: document.getElementById("eventTitle").value.trim(),
    start,
    end,
    course: document.getElementById("eventCourse").value,
    semester: Number(document.getElementById("eventSemester").value),
    affectsSchoolDay: document.getElementById("eventAffectsSchoolDay").checked,
    campus: state.role === "CAMPUS" ? state.userCampus : document.getElementById("eventCampus").value,
    classesOf: eventTypes[document.getElementById("eventType").value]?.classesOf ? document.getElementById("eventClassesOf").value || null : null,
  };
  const saved = editingEventId
    ? await mutate(`events/${encodeURIComponent(editingEventId)}`, { method: "PUT", body })
    : await mutate("events", { body });
  if (!saved) return;
  document.getElementById("eventDialog").close();
  showToast(withReopenNotice(saved, editingEventId ? "Evento atualizado e contagem recalculada." : "Evento incluído e contagem recalculada."));
}

async function removeEvent(eventId) {
  const event = year().events.find((item) => item.id === eventId);
  if (!event || !canEditEvent(event)) return;
  const removed = await mutate(`events/${encodeURIComponent(eventId)}`, { method: "DELETE" });
  if (removed) showToast(withReopenNotice(removed, "Evento removido e contagem recalculada."));
}

async function moveEvent(eventId, newDate) {
  const event = year().events.find((item) => item.id === eventId);
  if (!event) return;
  if (!canEditEvent(event)) {
    showToast("Você não tem permissão para mover este evento.");
    return;
  }
  const newEnd = calendarRules.addDays(newDate, dateRange(event.start, event.end).length - 1);
  if (!isInAcademicPeriod(newEnd)) {
    showToast("O evento ficaria fora do período acadêmico.");
    return;
  }
  const body = eventBody(event, { start: newDate, end: newEnd });
  const moved = await mutate(`events/${encodeURIComponent(eventId)}`, { method: "PUT", body });
  if (moved) showToast(withReopenNotice(moved, "Evento movido e contagem recalculada."));
}

function validateBeforeSubmit() {
  return calendarRules.meetsSchoolDayRules(scopedCampusEvents(false));
}

// Mesmo dia e mês, deslocado em anos; 29/02 vira 28/02 em ano não bissexto.
function shiftDate(isoDate, years) {
  const [yearPart, month, day] = isoDate.split("-").map(Number);
  const targetYear = yearPart + years;
  const lastDay = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
  return `${targetYear}-${String(month).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

function openInitDialog(copyFromId = "") {
  const reference = sortedYears().find((item) => item.id === copyFromId) || sortedYears()[0];
  const nextYear = new Date().getFullYear() + 1;
  document.getElementById("initStart").value = reference ? shiftDate(reference.calendar.start, 1) : `${nextYear}-02-01`;
  document.getElementById("initEnd").value = reference ? shiftDate(reference.calendar.end, 1) : `${nextYear + 1}-01-31`;
  document.getElementById("initCopyFrom").innerHTML =
    '<option value="">Não copiar (começar vazio)</option>' +
    sortedYears().map((item) => `<option value="${escapeHtml(item.id)}">Ano letivo ${academicYearLabel(item.calendar)}</option>`).join("");
  document.getElementById("initCopyFrom").value = copyFromId;
  document.getElementById("initCopyCampus").checked = false;
  updateInitCopyField();
  document.getElementById("initDialog").showModal();
}

function updateInitCopyField() {
  document.getElementById("initCopyCampusField").hidden = !document.getElementById("initCopyFrom").value;
}

async function initializeCalendar(event) {
  event.preventDefault();
  const start = document.getElementById("initStart").value;
  const end = document.getElementById("initEnd").value;
  if (end <= start) {
    showToast("A data de fim deve ser posterior à data de início.");
    return;
  }
  try {
    const data = await api("/api/years", {
      method: "POST",
      body: {
        start,
        end,
        copyFrom: document.getElementById("initCopyFrom").value,
        includeCampusEvents: document.getElementById("initCopyCampus").checked,
      },
    });
    state.activeYearId = data.year.id;
    state.selectedMonthIndex = 0;
    await loadYears();
    await loadAudit();
    document.getElementById("initDialog").close();
    document.getElementById("reportOutput").innerHTML = "";
    render();
    const skippedText = data.skipped ? ` ${data.skipped} evento(s) ficaram fora do novo período e não foram copiados.` : "";
    showToast(`Ano letivo ${academicYearLabel()} criado com ${data.copied} evento(s).${skippedText}`);
  } catch (error) {
    showToast(error.message);
  }
}

async function submitCalendar() {
  const campus = currentCampus();
  if (campus === allCampuses) {
    showToast("Selecione um campus para enviar.");
    return;
  }
  if (!campusCanEdit(campus)) {
    showToast(year().basePublished ? `O calendário está na etapa "${year().campusStatus[campus]?.status}" e não pode ser enviado agora.` : "Aguarde a Reitoria publicar o calendário base.");
    return;
  }
  if (!validateBeforeSubmit()) {
    showToast("Envio bloqueado: cada semestre precisa ter exatamente 100 dias letivos em cada curso.");
    return;
  }
  const council = flow.configOf(year().campusStatus[campus]?.status)?.council;
  if (await mutate(`campus/${encodeURIComponent(campus)}/submit`)) showToast(council ? `Calendário reenviado ao relator do ${council}.` : "Calendário enviado à Reitoria.");
}

// Devolução pela Reitoria ou pedido de correção do relator: os dois pedem um texto para o campus.
function openReviewDialog(mode, campus) {
  const council = mode === "fix" ? flow.statuses[statusKey(campus)].council : null;
  document.getElementById("reviewCampus").value = campus;
  document.getElementById("reviewMode").value = mode;
  document.getElementById("reviewTitle").textContent = mode === "fix" ? `Pedir correção a ${campus}` : `Devolver o calendário de ${campus}`;
  document.getElementById("reviewLabel").textContent = mode === "fix" ? "Correções necessárias" : "Motivo e ajustes necessários";
  document.getElementById("reviewHint").textContent =
    mode === "fix"
      ? `O pedido vai direto ao campus, que tem 5 dias para corrigir e reenviar ao relator do ${council}. A Reitoria recebe uma cópia.`
      : "O campus verá este texto e terá 5 dias para corrigir e reenviar o calendário.";
  document.getElementById("reviewSubmit").textContent = mode === "fix" ? "Pedir correção" : "Devolver";
  document.getElementById("reviewReason").value = "";
  document.getElementById("reviewDialog").showModal();
}

async function reviewFromForm(event) {
  event.preventDefault();
  const campus = document.getElementById("reviewCampus").value;
  const mode = document.getElementById("reviewMode").value;
  const reason = document.getElementById("reviewReason").value.trim();
  if (!reason) {
    showToast("Descreva o que o campus precisa ajustar.");
    return;
  }
  const path = mode === "fix" ? "council" : "review";
  const body = mode === "fix" ? { action: "fix", reason } : { action: "return", reason };
  if (!(await mutate(`campus/${encodeURIComponent(campus)}/${path}`, { body }))) return;
  document.getElementById("reviewDialog").close();
  showToast(mode === "fix" ? `${campus}: correção pedida. O campus foi avisado.` : `${campus}: devolvido ao campus.`);
}

async function councilApprove(campus) {
  if (await mutate(`campus/${encodeURIComponent(campus)}/council`, { body: { action: "approve" } })) showToast(`${campus}: aprovado.`);
}

async function councilApproveAll(council) {
  const pending = campuses.filter((campus) => statusKey(campus) === flow.councils[council].review);
  if (!pending.length || !confirm(`Aprovar o calendário de ${pending.length} campus(i): ${pending.join(", ")}?`)) return;
  for (const campus of pending) {
    if (!(await mutate(`campus/${encodeURIComponent(campus)}/council`, { body: { action: "approve" } }))) return;
  }
  showToast(`${pending.length} campus(i) aprovados no ${council}.`);
}

async function publishCampus(campus) {
  if (!confirm(`Confirmar a publicação do calendário de ${campus}? Ele passa a aparecer na página pública.`)) return;
  if (await mutate(`campus/${encodeURIComponent(campus)}/publish`)) showToast(`${campus}: calendário publicado.`);
}

async function reopenCampus(campus) {
  if (!confirm(`Reabrir o calendário de ${campus}? Ele volta ao campus como "Devolvido pela Reitoria".`)) return;
  if (await mutate(`campus/${encodeURIComponent(campus)}/review`, { body: { action: "reopen" } })) showToast(`${campus} reaberto para ajustes.`);
}

// Envio de todos os campi ao relator do conselho, ou prorrogação do prazo.
function openCouncilDialog(mode, council) {
  const config = flow.councils[council];
  const review = year().councils?.[council];
  document.getElementById("councilKey").value = council;
  document.getElementById("councilMode").value = mode;
  document.getElementById("councilTitle").textContent = mode === "send" ? `Enviar ao relator do ${config.label}` : `Prorrogar o prazo do ${config.label}`;
  document.getElementById("councilEmailField").hidden = mode !== "send";
  document.getElementById("councilEmail").required = mode === "send";
  document.getElementById("councilEmail").value = mode === "send" && review ? review.relatorEmail : "";
  document.getElementById("councilDaysField").hidden = mode !== "extend";
  const ready = campuses.filter((campus) => statusKey(campus) === config.from);
  document.getElementById("councilHint").textContent =
    mode === "send"
      ? `${review ? `O calendário de ${ready.join(", ")} vai` : `Os calendários dos ${campuses.length} campi vão`} para o relator, que recebe um e-mail e tem acesso ao sistema por ${config.reviewDays} dias (até ${formatDate(flow.addDays(year().today, config.reviewDays))}). Correções pedidas por ele vão direto ao campus.`
      : `Prazo atual: ${deadlineLabel(review.deadline)}. O acesso do relator acompanha o novo prazo.`;
  document.getElementById("councilSubmit").textContent = mode === "send" ? "Enviar" : "Prorrogar";
  document.getElementById("councilDialog").showModal();
}

async function councilFromForm(event) {
  event.preventDefault();
  const council = document.getElementById("councilKey").value;
  const mode = document.getElementById("councilMode").value;
  const body = mode === "send" ? { relatorEmail: document.getElementById("councilEmail").value.trim() } : { days: Number(document.getElementById("councilDays").value) };
  if (!(await mutate(`council/${council}/${mode}`, { body }))) return;
  document.getElementById("councilDialog").close();
  showToast(mode === "send" ? `Calendários enviados ao relator do ${council}.` : `Prazo do ${council} prorrogado.`);
}

let yearDeleteArmed = false;

function canDeleteYear() {
  if (isFinalPublished()) return false;
  return !year().basePublished || state.role === "ADMIN";
}

function openYearDialog() {
  const locked = year().basePublished;
  document.getElementById("yearDialogTitle").textContent = `Editar ano letivo ${academicYearLabel()}`;
  document.getElementById("yearStart").value = year().calendar.start;
  document.getElementById("yearEnd").value = year().calendar.end;
  ["yearStart", "yearEnd", "yearSaveButton"].forEach((id) => (document.getElementById(id).disabled = locked));
  document.getElementById("yearPeriodHint").textContent = locked
    ? "A base já foi publicada: o período não pode mais ser alterado."
    : "O período só pode ser corrigido antes de publicar a base, e todos os eventos precisam continuar dentro dele.";
  document.getElementById("yearDeleteZone").hidden = !canDeleteYear();
  yearDeleteArmed = false;
  document.getElementById("yearDeleteButton").textContent = "Excluir ano letivo";
  document.getElementById("yearDialog").showModal();
}

async function saveYearPeriod(event) {
  event.preventDefault();
  const body = { start: document.getElementById("yearStart").value, end: document.getElementById("yearEnd").value };
  if (body.end <= body.start) {
    showToast("A data de fim deve ser posterior à data de início.");
    return;
  }
  try {
    await api(`/api/years/${encodeURIComponent(year().id)}`, { method: "PUT", body });
    await loadYears();
    await loadAudit();
    document.getElementById("yearDialog").close();
    render();
    showToast(`Período atualizado: ${formatDate(body.start)} a ${formatDate(body.end)}.`);
  } catch (error) {
    showToast(error.message);
  }
}

// Exclusão em dois cliques, para não apagar um ano por engano.
async function deleteYear() {
  if (!yearDeleteArmed) {
    yearDeleteArmed = true;
    document.getElementById("yearDeleteButton").textContent = `Confirmar exclusão de ${academicYearLabel()}`;
    return;
  }
  const label = academicYearLabel();
  try {
    await api(`/api/years/${encodeURIComponent(year().id)}`, { method: "DELETE", body: {} });
    state.activeYearId = "";
    await loadYears();
    await loadAudit();
    document.getElementById("yearDialog").close();
    render();
    showToast(`Ano letivo ${label} excluído.`);
  } catch (error) {
    showToast(error.message);
  }
}

function openPublishDialog() {
  if (year().basePublished) {
    showToast("O calendário base já está publicado.");
    return;
  }
  const warnings = calendarRules.reviewWarnings(year().events.filter((event) => !event.campus));
  document.getElementById("publishWarningsBox").hidden = !warnings.length;
  document.getElementById("publishWarnings").innerHTML = warningItems(warnings);
  document.getElementById("publishDialog").showModal();
}

async function publishBase(event) {
  event.preventDefault();
  if (!(await mutate("publish-base"))) return;
  document.getElementById("publishDialog").close();
  showToast("Calendário base publicado. Os campi já podem montar os calendários.");
}

// Ações que dependem de um ano letivo já criado.
const actionsWithoutYear = ["open-init", "close-init", "close-year", "close-import", "close-history", "close-count", "close-holidays", "logout", "manage-users", "edit-user", "remove-user", "cancel-user-edit", "close-dialog", "close-review", "close-publish", "close-council"];

document.addEventListener("click", (event) => {
  const action = event.target.dataset.action;
  if (!action) return;
  if (!year() && !actionsWithoutYear.includes(action)) {
    showToast(can("init-calendar") ? "Crie um ano letivo primeiro." : "Nenhum ano letivo cadastrado ainda.");
    return;
  }
  if (action === "remove-event") {
    removeEvent(event.target.dataset.eventId);
    return;
  }
  if (action === "edit-event") {
    openEditEventDialog(event.target.dataset.eventId);
    return;
  }

  if (action === "open-reitoria-event" && can("reitoria-events")) openEventDialog("REITORIA");
  if (action === "open-campus-event" && can("campus-events")) openEventDialog("CAMPUS");
  if (action === "close-dialog") document.getElementById("eventDialog").close();
  if (action === "open-init" && can("init-calendar")) openInitDialog();
  if (action === "open-year" && can("init-calendar")) openYearDialog();
  if (action === "history") openHistory(event.target.dataset.campus);
  if (action === "close-history") document.getElementById("historyDialog").close();
  if (action === "previous-month") goToMonth(state.selectedMonthIndex - 1);
  if (action === "next-month") goToMonth(state.selectedMonthIndex + 1);
  if (action === "count-detail") openCountDetail(event.target.dataset.course, Number(event.target.dataset.semester));
  if (action === "close-count") document.getElementById("countDialog").close();
  if (action === "open-holidays" && can("reitoria-events")) openHolidayDialog();
  if (action === "open-import" && can("import-events")) openImportDialog();
  if (action === "close-import") document.getElementById("importDialog").close();
  if (action === "download-template") downloadFile("modelo-calendario-ifms.csv", calendarImport.templateCsv(), "text/csv;charset=utf-8");
  if (action === "close-holidays") document.getElementById("holidayDialog").close();
  if (action === "close-year") document.getElementById("yearDialog").close();
  if (action === "delete-year" && can("init-calendar")) deleteYear();
  if (action === "close-init") document.getElementById("initDialog").close();
  if (action === "publish-base" && can("publish-base")) openPublishDialog();
  if (action === "close-publish") document.getElementById("publishDialog").close();
  if (action === "submit" && can("submit-calendar")) submitCalendar();
  const campusTarget = event.target.dataset.campus;
  if (action === "return-campus" && can("approve-calendar")) openReviewDialog("return", campusTarget);
  if (action === "council-fix" && can("council-review")) openReviewDialog("fix", campusTarget);
  if (action === "council-approve" && can("council-review")) councilApprove(campusTarget);
  if (action === "council-approve-all" && can("council-review")) councilApproveAll(event.target.dataset.council);
  if (action === "publish-campus" && can("publish-campus")) publishCampus(campusTarget);
  if (action === "reopen-campus" && state.role === "ADMIN") reopenCampus(campusTarget);
  if (action === "send-council" && can("approve-calendar")) openCouncilDialog("send", event.target.dataset.council);
  if (action === "extend-council" && can("approve-calendar")) openCouncilDialog("extend", event.target.dataset.council);
  if (action === "close-council") document.getElementById("councilDialog").close();
  if (action === "close-review") document.getElementById("reviewDialog").close();
  if (action === "select-campus") {
    state.selectedCampus = event.target.dataset.campus;
    saveState();
    render();
    showView("annual");
    showToast(`Mostrando o calendário de ${state.selectedCampus}.`);
  }
  if (action === "duplicate" && can("init-calendar")) openInitDialog(state.activeYearId);
  if (action === "simulate" || action === "validate") {
    renderValidation();
    showToast("Validações recalculadas.");
  }
  if (action === "print") printAnnual();
  if (action === "official-pdf") openOfficialPrint();
  if (action === "excel") downloadCsv();
  if (action === "compare" && can("view-all-campi")) renderComparison();
  if (action === "logout") logout();
  if (action === "manage-users" && can("manage-admin")) showView("users");
  if (action === "edit-user" && can("manage-admin")) editUser(event.target.dataset.email);
  if (action === "remove-user" && can("manage-admin")) removeUser(event.target.dataset.email);
  if (action === "cancel-user-edit") resetUserForm();
  if (action === "manage-campi" && can("manage-admin")) {
    document.getElementById("adminOutput").textContent = campuses
      .map((campus) => {
        const localEvents = year().events.filter((item) => item.campus === campus).length;
        return `${campus}: ${year().campusStatus[campus]?.status} · ${localEvents} evento(s) específico(s)`;
      })
      .join("\n");
  }
});

document.getElementById("eventForm").addEventListener("submit", addEventFromForm);
document.getElementById("initForm").addEventListener("submit", initializeCalendar);
document.getElementById("initCopyFrom").addEventListener("change", updateInitCopyField);
document.getElementById("reviewForm").addEventListener("submit", reviewFromForm);
document.getElementById("councilForm").addEventListener("submit", councilFromForm);
document.getElementById("publishForm").addEventListener("submit", publishBase);
document.getElementById("yearForm").addEventListener("submit", saveYearPeriod);
document.getElementById("holidayForm").addEventListener("submit", addHolidays);
document.getElementById("importForm").addEventListener("submit", importEvents);
document.getElementById("importFile").addEventListener("change", () => readImportFile().catch((error) => showToast(error.message)));
document.getElementById("importRows").addEventListener("change", updateImportButton);
document.getElementById("eventSearch").addEventListener("input", () => year() && renderEvents());
document.getElementById("eventListType").addEventListener("change", () => year() && renderEvents());
document.getElementById("eventCampus").addEventListener("change", updateReopenHint);
document.getElementById("yearFilter").addEventListener("change", async (event) => {
  state.activeYearId = event.target.value;
  state.selectedMonthIndex = 0;
  document.getElementById("reportOutput").innerHTML = "";
  saveState();
  try {
    await refreshYear();
  } catch (error) {
    showToast(error.message);
  }
  render();
});
document.getElementById("userForm").addEventListener("submit", saveUserFromForm);
document.getElementById("userRole").addEventListener("change", updateUserCampusField);
document.getElementById("devLoginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await signIn("/api/auth/dev", { email: document.getElementById("devLoginEmail").value });
});
document.getElementById("campusFilter").addEventListener("change", (event) => {
  if (state.role === "CAMPUS") return;
  state.selectedCampus = event.target.value;
  saveState();
  render();
});
document.getElementById("eventFilter").addEventListener("change", (event) => {
  state.eventFilter = event.target.value;
  saveState();
  render();
});
document.getElementById("monthSelector").addEventListener("change", (event) => goToMonth(Number(event.target.value)));
document.querySelectorAll('input[name="eventDateMode"]').forEach((input) => {
  input.addEventListener("change", updateDateMode);
});
document.getElementById("eventType").addEventListener("change", () => {
  updateSchoolDayCheckbox();
  syncEventCampusField();
  updateReopenHint();
});
document.getElementById("eventStart").addEventListener("change", () => {
  if (document.querySelector('input[name="eventDateMode"]:checked').value === "single") {
    document.getElementById("eventEnd").value = document.getElementById("eventStart").value;
  }
});
document.querySelectorAll("nav button").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.view));
});
document.getElementById("monthGrid").addEventListener("dblclick", (event) => {
  if (event.target.closest("button")) return;
  const day = event.target.closest(".day[data-date]");
  if (!day) return;
  if (isFinalPublished()) {
    showToast("Todos os campi estão publicados: o ano está travado. Só o Administrador reabre um campus, na tela Fluxo.");
    return;
  }
  const eventElement = event.target.closest("[data-event-id]");
  if (eventElement) {
    const calendarEvent = year().events.find((item) => item.id === eventElement.dataset.eventId);
    if (calendarEvent && canEditEvent(calendarEvent)) openEditEventDialog(calendarEvent.id);
    else if (calendarEvent?.scope === "REITORIA" && year().basePublished) showToast("O calendário base foi publicado e não pode mais ser alterado.");
    else showToast("Você não tem permissão para editar este evento.");
    return;
  }
  const scope = can("reitoria-events") ? "REITORIA" : "CAMPUS";
  if (can(scope === "REITORIA" ? "reitoria-events" : "campus-events")) openEventDialog(scope, day.dataset.date);
});
document.addEventListener("dragstart", (event) => {
  if (event.target.closest("button")) {
    event.preventDefault();
    return;
  }
  if (event.target.dataset.eventId) event.dataTransfer.setData("text/plain", event.target.dataset.eventId);
});
document.addEventListener("dragover", (event) => {
  if (event.target.closest(".day[data-date]")) event.preventDefault();
});
document.addEventListener("drop", (event) => {
  const day = event.target.closest(".day[data-date]");
  if (!day) return;
  event.preventDefault();
  moveEvent(event.dataTransfer.getData("text/plain"), day.dataset.date);
});

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      method: options.method || "GET",
      headers: { "Content-Type": "application/json" },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new Error(`Sem conexão com o servidor (${path}). Verifique a internet ou a VPN e tente de novo.`);
  }
  const data = await response.json().catch(() => null);
  if (response.status === 401 && currentUser) showLogin("Sua sessão expirou. Entre novamente.");
  if (!response.ok) {
    if (data?.error) throw new Error(data.error);
    // Resposta que não veio do sistema (proxy, firewall ou servidor fora do ar): mostra o código para a TI.
    const hint = response.status >= 500 ? " O servidor ou o proxy está indisponível." : " A resposta não veio do sistema (proxy ou firewall).";
    throw new Error(`Erro ${response.status} ao acessar ${path}.${hint} Informe este código à TI.`);
  }
  if (data === null) throw new Error(`Resposta inesperada de ${path}: não veio do sistema. Informe à TI.`);
  return data;
}

async function refreshYear() {
  currentYear = state.activeYearId ? decorateYear((await api(`/api/years/${encodeURIComponent(state.activeYearId)}`)).year) : null;
}

async function loadYears() {
  academicYears = await api("/api/years");
  if (!academicYears.some((item) => item.id === state.activeYearId)) state.activeYearId = academicYears[0]?.id || "";
  saveState();
  await refreshYear();
  if (state.selectedMonthIndex >= (year() ? getAcademicMonths().length : 1)) state.selectedMonthIndex = 0;
}

async function loadAdminStatus() {
  adminStatus = can("manage-admin") ? await api("/api/admin/status").catch(() => null) : null;
  renderAdminStatus();
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Situação do banco para o Administrador, com aviso em destaque se ele não sobreviver a um deploy.
function renderAdminStatus() {
  const warning = document.getElementById("storageWarning");
  const list = document.getElementById("databaseStatus");
  if (!adminStatus) {
    warning.hidden = true;
    list.innerHTML = "";
    return;
  }
  const { database, storage } = adminStatus;
  warning.hidden = storage.persistent !== false;
  warning.textContent = storage.persistent === false
    ? `Atenção, Administrador: o banco de dados não está num disco persistente. ${storage.reason} Peça à TI para montar um volume em ${database.path.replace(/\/[^/]+$/, "")} e baixe uma cópia do banco agora.`
    : "";
  const persistence = storage.persistent === true ? "Sim" : storage.persistent === false ? "Não — será apagado no próximo deploy" : "Não verificado";
  list.innerHTML = [
    ["Arquivo", database.path],
    ["Tamanho", formatBytes(database.sizeBytes)],
    ["Criado em", database.createdAt ? formatDateTime(database.createdAt) : "-"],
    ["Disco persistente", persistence],
    ["Detalhe", storage.reason],
    ["Conteúdo", `${database.counts.users} usuário(s), ${database.counts.years} ano(s) letivo(s), ${database.counts.events} evento(s), ${database.counts.audit} registro(s) de auditoria`],
  ]
    .map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd class="${label === "Disco persistente" && storage.persistent === false ? "count-off" : ""}">${escapeHtml(value)}</dd>`)
    .join("");
}

async function loadAudit() {
  auditEntries = can("view-audit") ? await api("/api/audit").catch(() => []) : [];
}

function applyUser(user) {
  currentUser = user;
  state.role = user.role;
  if (user.campus) state.userCampus = user.campus;
  saveState();
}

function showLogin(message = "") {
  currentUser = null;
  adminStatus = null;
  document.getElementById("storageWarning").hidden = true;
  users = [];
  academicYears = [];
  currentYear = null;
  auditEntries = [];
  document.body.classList.add("signed-out");
  document.getElementById("loginMessage").textContent = message;
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
}

async function onSignedIn(user) {
  applyUser(user);
  document.getElementById("loginMessage").textContent = "";
  document.body.classList.remove("signed-out");
  showView("dashboard");
  try {
    await loadYears();
    await loadAudit();
  } catch (error) {
    showToast(error.message);
  }
  render();
  if (can("manage-admin")) {
    await loadUsers();
    await loadAdminStatus();
    await loadOutbox();
  }
}

async function signIn(path, body) {
  try {
    await onSignedIn(await api(path, { method: "POST", body }));
  } catch (error) {
    document.getElementById("loginMessage").textContent = error.message;
  }
}

async function logout() {
  await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
  window.google?.accounts.id.disableAutoSelect();
  showLogin();
}

function setupGoogleButton(clientId) {
  if (!clientId) {
    document.getElementById("loginMessage").textContent = "Login com Google não configurado no servidor (GOOGLE_CLIENT_ID).";
    return;
  }
  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  script.onload = () => {
    google.accounts.id.initialize({
      client_id: clientId,
      hd: "ifms.edu.br",
      callback: ({ credential }) => signIn("/api/auth/google", { credential }),
    });
    google.accounts.id.renderButton(document.getElementById("googleButton"), {
      theme: "outline",
      size: "large",
      text: "signin_with",
      locale: "pt-BR",
    });
  };
  script.onerror = () => {
    document.getElementById("loginMessage").textContent = "Não foi possível carregar o login do Google.";
  };
  document.head.append(script);
}

async function boot() {
  try {
    const config = await api("/api/config");
    document.getElementById("devLoginForm").hidden = !config.devLogin;
    setupGoogleButton(config.googleClientId);
  } catch (error) {
    document.getElementById("loginMessage").textContent = error.message;
    return;
  }
  let user;
  try {
    user = await api("/api/me");
  } catch {
    showLogin(document.getElementById("loginMessage").textContent);
    return;
  }
  // Um erro ao montar a tela não pode parecer "sessão expirada": mostra a mensagem.
  try {
    await onSignedIn(user);
  } catch (error) {
    console.error(error);
    showToast(`Erro ao carregar o sistema: ${error.message}`);
  }
}

boot();

function updateDateMode() {
  const mode = document.querySelector('input[name="eventDateMode"]:checked').value;
  const endField = document.getElementById("eventEndField");
  const endInput = document.getElementById("eventEnd");
  const startInput = document.getElementById("eventStart");
  document.getElementById("eventStartLabel").textContent = mode === "single" ? "Data" : "Início";
  endField.hidden = mode === "single";
  endInput.required = mode === "range";
  if (mode === "single") endInput.value = startInput.value;
}

// Sugere o 2º semestre para datas posteriores ao fim do 1º semestre já cadastrado.
// Um 1º semestre com uma data só (o início, cadastrado como dia único) ainda não tem fim:
// a próxima data é o fim dele, não o início do 2º.
function guessSemester(date) {
  const firstSemesterEnds = Object.keys(courseRules)
    .map((course) => getSemesterBoundaries(course, 1))
    .filter((bounds) => bounds.start && bounds.end && bounds.start !== bounds.end)
    .map((bounds) => bounds.end)
    .sort();
  return firstSemesterEnds.length && date > firstSemesterEnds[firstSemesterEnds.length - 1] ? 2 : 1;
}

function updateSchoolDayCheckbox() {
  const type = document.getElementById("eventType").value;
  const swap = Boolean(eventTypes[type]?.swap);
  document.getElementById("eventSemesterField").hidden = !boundaryTypes.includes(type);
  const checkbox = document.getElementById("eventAffectsSchoolDay");
  const disabled = Boolean(eventTypes[type]?.alwaysNonSchoolDay);
  checkbox.disabled = disabled;
  const informational = Boolean(eventTypes[type]?.informational);
  const boundary = boundaryTypes.includes(type);
  if (disabled || swap || informational || boundary) checkbox.checked = false;
  // Troca: um dia deixa de ser letivo e outro passa a ser; não há período nem marcação manual.
  // Tipos informativos (prazos, atividades, ajuste de horário) não mexem na contagem.
  // Início/Fim de aulas já define o semestre: os dias letivos saem dos dias da semana de cada curso.
  document.getElementById("eventAffectsSchoolDayField").hidden = swap || informational || boundary;
  document.getElementById("eventDateModeField").hidden = swap;
  document.getElementById("eventSwapField").hidden = !swap;
  document.getElementById("eventSwapDate").required = swap;
  // "Com aulas de": sábado letivo, ajuste de horário e reposição de troca podem seguir o horário de outro dia.
  document.getElementById("eventClassesOfField").hidden = !eventTypes[type]?.classesOf;
  document.getElementById("eventClassesOf").options[0].textContent = swap ? "Do dia que deixa de ser letivo" : "Do próprio dia";
  if (swap) {
    document.querySelector('input[name="eventDateMode"][value="single"]').checked = true;
    updateDateMode();
    document.getElementById("eventStartLabel").textContent = "Dia que deixa de ser letivo";
  }
}

// Avisa a Reitoria quando salvar vai devolver um campus já enviado ou aprovado para edição.
function updateReopenHint() {
  const hint = document.getElementById("eventReopenHint");
  const scope = eventTypes[document.getElementById("eventType").value]?.scope;
  const campus = document.getElementById("eventCampus").value;
  const status = year()?.campusStatus[campus]?.status;
  const willReopen = state.role !== "CAMPUS" && scope === "CAMPUS" && status === flow.statuses.REITORIA.label;
  const locked = state.role !== "CAMPUS" && scope === "CAMPUS" && status && !willReopen && !editableStatuses.includes(status);
  hint.hidden = !willReopen && !locked;
  hint.textContent = willReopen
    ? `O calendário de ${campus} está "${status}". Ao salvar, ele é devolvido ao campus para revisar a contagem e enviar de novo.`
    : locked
      ? `O calendário de ${campus} está na etapa "${status}" e não pode ser alterado agora.`
      : "";
}
