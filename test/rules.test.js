const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../public/rules.js");

// Fim das aulas para chegar a exatamente `total` dias letivos a partir do início.
function endFor(course, start, total = 100) {
  const allowed = rules.courseRules[course].allowedWeekdays;
  let date = start;
  let count = 0;
  for (;;) {
    if (allowed.includes(rules.weekday(date))) count += 1;
    if (count === total) return date;
    date = rules.addDays(date, 1);
  }
}

function boundaries(course, semester, start) {
  const type = rules.courseRules[course].boundaryType;
  return [
    { type, title: "Início", start, end: start, course, semester },
    { type, title: "Fim", start: endFor(course, start), end: endFor(course, start), course, semester },
  ];
}

const tecnico1 = boundaries("Técnico", 1, "2027-02-08"); // segunda-feira

test("Técnico conta só de segunda a sexta", () => {
  assert.equal(rules.countCourseSchoolDays(tecnico1, "Técnico", 1).total, 100);
  const saturday = "2027-02-13";
  assert.equal(rules.weekday(saturday), 6);
  assert.equal(rules.countCourseSchoolDays(tecnico1, "Técnico", 1).dates.has(saturday), false);
});

test("Graduação conta todos os sábados", () => {
  const graduacao = boundaries("Graduação", 1, "2027-02-08");
  const result = rules.countCourseSchoolDays(graduacao, "Graduação", 1);
  assert.equal(result.total, 100);
  assert.equal(result.dates.has("2027-02-13"), true);
});

test("semestre sem início ou fim não conta dias", () => {
  assert.equal(rules.countCourseSchoolDays(tecnico1, "Técnico", 2).total, 0);
  assert.equal(rules.meetsSchoolDayRules(tecnico1), false);
});

test("recesso institucional (da base) é dia não letivo para todos os campi", () => {
  assert.equal(rules.eventTypes["Recesso institucional"].scope, "REITORIA");
  const recess = { type: "Recesso institucional", title: "Carnaval - Recesso", start: "2027-02-10", end: "2027-02-10" };
  assert.equal(rules.countCourseSchoolDays([...tecnico1, recess], "Técnico", 1).total, 99);
  assert.equal(rules.eventsForCampus([recess], "Coxim").length, 1);
});

test("feriado municipal é dia não letivo", () => {
  const events = [...tecnico1, { type: "Feriado Municipal", title: "x", start: "2027-03-02", end: "2027-03-02", campus: "Coxim" }];
  assert.equal(rules.countCourseSchoolDays(events, "Técnico", 1).total, 99);
});

test("eventos de outro campus não entram na contagem do campus", () => {
  const events = [...tecnico1, { type: "Feriado Municipal", title: "x", start: "2027-03-02", end: "2027-03-02", campus: "Dourados" }];
  assert.equal(rules.countCourseSchoolDays(rules.eventsForCampus(events, "Coxim"), "Técnico", 1).total, 100);
});

test("troca de dia letivo: o dia original sai e a reposição entra", () => {
  const swap = { type: "Troca de Dia Letivo", title: "Troca", start: "2027-03-02", end: "2027-03-02", swapDate: "2027-03-06" };
  const result = rules.countCourseSchoolDays([...tecnico1, swap], "Técnico", 1);
  assert.equal(result.total, 100, "a troca mantém o total");
  assert.equal(result.dates.has("2027-03-02"), false);
  assert.equal(result.dates.has("2027-03-06"), true, "o sábado de reposição passa a ser letivo");
});

test("troca com reposição fora do semestre só tira o dia original", () => {
  const swap = { type: "Troca de Dia Letivo", title: "Troca", start: "2027-03-02", end: "2027-03-02", swapDate: "2027-12-30" };
  assert.equal(rules.countCourseSchoolDays([...tecnico1, swap], "Técnico", 1).total, 99);
});

test("evento marcado como letivo acrescenta o dia", () => {
  const saturday = { type: "Sábado Letivo", title: "Sábado", start: "2027-03-06", end: "2027-03-06", affectsSchoolDay: true };
  assert.equal(rules.countCourseSchoolDays([...tecnico1, saturday], "Técnico", 1).total, 101);
});

test("datas não dependem do fuso horário", () => {
  assert.deepEqual(rules.dateRange("2027-02-27", "2027-03-02"), ["2027-02-27", "2027-02-28", "2027-03-01", "2027-03-02"]);
  assert.equal(rules.addDays("2028-02-28", 1), "2028-02-29");
});

test("troca para um sábado não repõe nada na Graduação, onde o sábado já é letivo", () => {
  const graduacao = boundaries("Graduação", 1, "2027-02-08");
  const swap = { type: "Troca de Dia Letivo", title: "Troca", start: "2027-03-02", end: "2027-03-02", swapDate: "2027-03-06" };
  assert.equal(rules.countCourseSchoolDays([...graduacao, swap], "Graduação", 1).total, 99);
});

test("contagem explica o que cada evento tirou e acrescentou", () => {
  const holiday = { type: "Feriado Nacional", title: "Feriado", start: "2027-03-02", end: "2027-03-02" };
  const saturday = { type: "Sábado Letivo", title: "Sábado", start: "2027-03-06", end: "2027-03-06", affectsSchoolDay: true };
  const result = rules.countCourseSchoolDays([...tecnico1, holiday, saturday], "Técnico", 1);
  assert.equal(result.base, 100);
  assert.deepEqual(result.removed.map((entry) => [entry.date, entry.event.title]), [["2027-03-02", "Feriado"]]);
  assert.deepEqual(result.added.map((entry) => [entry.date, entry.event.title]), [["2027-03-06", "Sábado"]]);
  assert.equal(result.total, result.base - result.removed.length + result.added.length);
});

test("Páscoa e feriados móveis", () => {
  assert.equal(rules.easterDate(2025), "2025-04-20");
  assert.equal(rules.easterDate(2027), "2027-03-28");
  assert.equal(rules.easterDate(2028), "2028-04-16");
  const holidays = rules.nationalHolidays(2027);
  const find = (title) => holidays.find((holiday) => holiday.title.startsWith(title))?.date;
  assert.equal(find("Paixão"), "2027-03-26");
  assert.equal(find("Corpus Christi"), "2027-05-27");
  assert.deepEqual(holidays.filter((holiday) => holiday.title.startsWith("Carnaval")).map((holiday) => holiday.date), ["2027-02-08", "2027-02-09"]);
  assert.equal(holidays.find((holiday) => holiday.date === "2027-10-11").type, "Feriado Estadual");
});

test("feriados de um período que atravessa o ano civil", () => {
  const list = rules.holidaysInPeriod("2027-02-01", "2028-01-31");
  assert.equal(list[0].date, "2027-02-08");
  assert.equal(list.at(-1).date, "2028-01-01");
  assert.equal(list.some((holiday) => holiday.date === "2027-01-01"), false);
});

test("conferência aponta os problemas comuns", () => {
  const warnings = rules.reviewWarnings([
    ...tecnico1,
    { type: "Sábado Letivo", title: "Sábado errado", start: "2027-03-03", end: "2027-03-03", affectsSchoolDay: true },
    { type: "Sábado Letivo", title: "Fora", start: "2027-12-18", end: "2027-12-18", affectsSchoolDay: true, course: "Técnico" },
    { type: "Feriado Nacional", title: "A", start: "2027-04-21", end: "2027-04-21" },
    { type: "Feriado Nacional", title: "B", start: "2027-04-21", end: "2027-04-21" },
    { type: "Troca de Dia Letivo", title: "Troca no domingo", start: "2027-03-07", end: "2027-03-07", swapDate: "2027-03-13" },
  ]);
  const has = (text) => warnings.some((warning) => warning.includes(text));
  assert.ok(has("Técnico 2º semestre: falta cadastrar"));
  assert.ok(has("Graduação 1º semestre: falta cadastrar"));
  assert.ok(has('"Sábado errado"') && has("não cai num sábado"));
  assert.ok(has('"Fora"') && has("não altera a contagem"));
  assert.ok(has('Há mais de um "Feriado Nacional"'));
  assert.ok(has("Troca no domingo") && has("já não era dia letivo"));
});

test("conferência sem problemas", () => {
  const complete = Object.keys(rules.courseRules).flatMap((course) => [
    ...boundaries(course, 1, "2027-02-08"),
    ...boundaries(course, 2, "2027-08-02"),
  ]);
  assert.deepEqual(rules.reviewWarnings(complete), []);
});

test("tipos informativos (prazos, atividades, ajuste de horário) não alteram a contagem", () => {
  const informational = ["Ajuste de horário", "Prazo ou atividade", "Atividade do campus"].map((type) => ({
    type,
    title: type,
    start: "2027-03-02",
    end: "2027-03-12",
    affectsSchoolDay: true,
  }));
  assert.equal(rules.countCourseSchoolDays([...tecnico1, ...informational.map((event) => ({ ...event, affectsSchoolDay: false }))], "Técnico", 1).total, 100);
  for (const type of ["Ajuste de horário", "Prazo ou atividade", "Atividade do campus"]) assert.equal(rules.eventTypes[type].informational, true);
});

test("início/fim de aulas cadastrado como período não soma sábados e domingos, mesmo marcado como dia letivo", () => {
  const type = rules.courseRules.Técnico.boundaryType;
  const period = { type, title: "Aulas", start: "2027-02-08", end: endFor("Técnico", "2027-02-08"), course: "", semester: 1 };
  assert.equal(rules.countCourseSchoolDays([period], "Técnico", 1).total, 100);
  const marked = rules.countCourseSchoolDays([{ ...period, affectsSchoolDay: true }], "Técnico", 1);
  assert.equal(marked.total, 100, "dados antigos com a marcação continuam com 100 dias");
  assert.equal([...marked.dates].some((date) => [0, 6].includes(rules.weekday(date))), false);
  assert.equal(rules.canCountAsSchoolDay(type), false);
  assert.equal(rules.canCountAsSchoolDay("Sábado Letivo"), true);
  assert.deepEqual(rules.reviewWarnings([{ ...period, affectsSchoolDay: true }]).filter((warning) => warning.startsWith("Técnico 1")), []);
});

test("início e fim de aulas como dois dias únicos preenchem os dias letivos entre eles", () => {
  assert.equal(rules.countCourseSchoolDays(tecnico1, "Técnico", 1).total, 100);
  assert.equal(rules.countCourseSchoolDays([{ ...tecnico1[0] }, { ...tecnico1[1], semester: 2 }], "Técnico", 1).total, 1, "fim no 2º semestre deixa o 1º com um dia");
});

test("início/fim de aulas em período aparece só no primeiro e no último dia", () => {
  for (const course of Object.keys(rules.courseRules)) {
    const period = { type: rules.courseRules[course].boundaryType, title: "Aulas", start: "2027-02-08", end: "2027-06-30", semester: 1 };
    assert.deepEqual(rules.shownDates(period), ["2027-02-08", "2027-06-30"]);
    assert.equal(rules.isShownOn(period, "2027-03-10"), false);
    assert.equal(rules.isShownOn(period, "2027-06-30"), true);
  }
  const recess = { type: "Recesso", title: "Recesso", start: "2027-07-12", end: "2027-07-16" };
  assert.equal(rules.isShownOn(recess, "2027-07-14"), true, "outros períodos continuam marcados em todos os dias");
});

test("Graduação: período de aulas marcado como dia letivo não vira domingo letivo", () => {
  const type = rules.courseRules.Graduação.boundaryType;
  const period = { type, title: "Aulas", start: "2027-02-08", end: endFor("Graduação", "2027-02-08"), course: "", semester: 1, affectsSchoolDay: true };
  const result = rules.countCourseSchoolDays([period], "Graduação", 1);
  assert.equal(result.total, 100);
  assert.equal([...result.dates].some((date) => rules.weekday(date) === 0), false);
  assert.equal(result.dates.has("2027-02-13"), true, "sábado continua letivo na Graduação");
  assert.equal(rules.canCountAsSchoolDay(type), false);
});

test("Técnico: 100 dias seguidos dão 20 aulas de cada dia da semana", () => {
  const distribution = rules.weekdayDistribution(tecnico1, "Técnico", 1);
  assert.equal(distribution.ok, true);
  assert.deepEqual(distribution.days.map((item) => item.count), [20, 20, 20, 20, 20]);
});

test("feriado numa segunda deixa 19 segundas; sábado letivo com aulas de segunda repõe", () => {
  const holiday = { type: "Feriado Municipal", title: "Feriado", start: "2027-03-01", end: "2027-03-01", campus: "Coxim" };
  assert.equal(rules.weekday(holiday.start), 1);
  const withHoliday = [...tecnico1, holiday];
  const missing = rules.weekdayDistribution(withHoliday, "Técnico", 1);
  assert.equal(missing.days.find((item) => item.weekday === 1).count, 19);
  assert.ok(rules.reviewWarnings(withHoliday).some((warning) => warning.includes("19 aulas de segunda-feira (faltam 1 para 20)")));
  assert.deepEqual(missing.addTo, [1], "99 dias: acrescentar uma segunda");

  const saturday = { type: "Sábado Letivo", title: "Sábado", start: "2027-03-06", end: "2027-03-06", affectsSchoolDay: true, campus: "Coxim" };
  const unassigned = rules.weekdayDistribution([...withHoliday, saturday], "Técnico", 1);
  assert.deepEqual(unassigned.outside, [{ weekday: 6, count: 1 }], "sábado sem \"Com aulas de\" não conta para nenhum dia");
  assert.ok(rules.reviewWarnings([...withHoliday, saturday]).some((warning) => warning.includes('sem "Com aulas de"')));

  const fixed = rules.weekdayDistribution([...withHoliday, { ...saturday, classesOf: 1 }], "Técnico", 1);
  assert.equal(fixed.ok, true);
});

test("ajuste de horário muda o dia da semana das aulas; reposição de troca segue o dia que saiu", () => {
  const adjust = { type: "Ajuste de horário", title: "Quarta com aulas de sexta", start: "2027-03-03", end: "2027-03-03", classesOf: 5 };
  const adjusted = rules.weekdayDistribution([...tecnico1, adjust], "Técnico", 1);
  assert.equal(adjusted.days.find((item) => item.weekday === 3).count, 19);
  assert.equal(adjusted.days.find((item) => item.weekday === 5).count, 21);

  const swap = { type: "Troca de Dia Letivo", title: "Troca", start: "2027-03-01", end: "2027-03-01", swapDate: "2027-03-06" };
  assert.equal(rules.weekdayDistribution([...tecnico1, swap], "Técnico", 1).ok, true, "sábado de reposição de uma segunda conta como segunda");
  assert.equal(rules.classesWeekday([swap], "Técnico", "2027-03-06"), 1);
  assert.equal(rules.classesWeekday([{ ...swap, classesOf: 4 }], "Técnico", "2027-03-06"), 4);
});

test("Graduação: 16 a 17 de cada dia, sábado incluído", () => {
  const graduacao = boundaries("Graduação", 1, "2027-02-08");
  const distribution = rules.weekdayDistribution(graduacao, "Graduação", 1);
  assert.equal(distribution.label, "16 a 17");
  assert.deepEqual(distribution.days.map((item) => item.weekday), [1, 2, 3, 4, 5, 6]);
  assert.equal(distribution.days.reduce((total, item) => total + item.count, 0), 100);
  assert.equal(distribution.ok, true, "quatro dias com 17 e dois com 16 é balanceado");
});

test("semestre com dias a mais: sugere de quais dias da semana tirar sem desbalancear", () => {
  const type = rules.courseRules.Graduação.boundaryType;
  const start = "2027-02-08"; // segunda
  // 102 dias de segunda a sábado: 17 de cada dia.
  let end = start;
  for (let count = rules.weekday(start) === 0 ? 0 : 1; count < 102; ) {
    end = rules.addDays(end, 1);
    if (rules.weekday(end) !== 0) count += 1;
  }
  const events = [
    { type, title: "Início", start, end: start, semester: 1 },
    { type, title: "Fim", start: end, end, semester: 1 },
  ];
  const distribution = rules.weekdayDistribution(events, "Graduação", 1);
  assert.equal(distribution.total, 102);
  assert.equal(distribution.excess, 2);
  assert.deepEqual(distribution.days.map((item) => item.count), [17, 17, 17, 17, 17, 17]);
  assert.deepEqual(distribution.removeFrom, [1, 2, 3, 4, 5, 6]);
  assert.ok(rules.reviewWarnings(events).some((warning) => warning.includes("tire 2 dia(s) entre")));

  // Com um feriado numa segunda, ficam 101: tirar mais um, de qualquer dia que ainda tem 17.
  const withHoliday = [...events, { type: "Feriado Nacional", title: "Feriado", start: "2027-03-01", end: "2027-03-01" }];
  const after = rules.weekdayDistribution(withHoliday, "Graduação", 1);
  assert.equal(after.excess, 1);
  assert.deepEqual(after.removeFrom, [2, 3, 4, 5, 6]);
});
