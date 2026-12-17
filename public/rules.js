// Regras do calendário compartilhadas entre o navegador e o servidor:
// tipos de evento, cursos, semestres e a contagem de dias letivos.
const calendarRules = (() => {
  const allCampusesLabel = "Todos os campi";

  // scope: quem é dono do evento. REITORIA = calendário base; CAMPUS = calendário do campus.
  // addableByReitoria: tipos do campus que a Reitoria também pode incluir para um campus.
  // swap: troca de dia letivo; o dia do evento deixa de ser letivo e o swapDate passa a ser.
  // informational: só informa (prazos, atividades, ajuste de horário); não altera a contagem.
  // classesOf: o dia pode seguir o horário de outro dia da semana ("Com aulas de"), para fechar
  // a quantidade de cada dia da semana no semestre. Na troca, vale para o dia de reposição.
  const eventTypes = {
    "Férias Docentes": { color: "#facc15", scope: "REITORIA", alwaysNonSchoolDay: true },
    Planejamento: { color: "#f9a8d4", scope: "REITORIA", alwaysNonSchoolDay: true },
    "Feriado Nacional": { color: "#d1d5db", scope: "REITORIA", alwaysNonSchoolDay: true },
    "Feriado Estadual": { color: "#86efac", scope: "REITORIA", alwaysNonSchoolDay: true },
    // Recesso que vale para todos os campi (ex.: Carnaval, emenda de feriado); o Recesso do campus continua existindo.
    "Recesso institucional": { color: "#3b82f6", scope: "REITORIA", alwaysNonSchoolDay: true },
    "Início/Fim de aulas Técnicas": { color: "#fb923c", scope: "REITORIA" },
    "Início/Fim de aulas Graduação": { color: "#c2410c", scope: "REITORIA" },
    "Feriado Municipal": { color: "#4ade80", scope: "CAMPUS", alwaysNonSchoolDay: true, addableByReitoria: true },
    Recesso: { color: "#60a5fa", scope: "CAMPUS", alwaysNonSchoolDay: true },
    "Sábado Letivo": { color: "#93c5fd", scope: "CAMPUS", classesOf: true },
    "Troca de Dia Letivo": { color: "#bbf7d0", scope: "CAMPUS", swap: true, classesOf: true },
    "Fechamento de Diários": { color: "#c084fc", scope: "CAMPUS" },
    "Entrega de Notas": { color: "#a855f7", scope: "CAMPUS" },
    "Ajuste de horário": { color: "#a7d9b2", scope: "CAMPUS", informational: true, addableByReitoria: true, classesOf: true },
    "Prazo ou atividade": { color: "#cbd5e1", scope: "REITORIA", informational: true },
    "Atividade do campus": { color: "#e2e8f0", scope: "CAMPUS", informational: true },
  };

  const courseRules = {
    Técnico: {
      boundaryType: "Início/Fim de aulas Técnicas",
      allowedWeekdays: [1, 2, 3, 4, 5],
      requiredDaysPerSemester: 100,
    },
    Graduação: {
      boundaryType: "Início/Fim de aulas Graduação",
      allowedWeekdays: [1, 2, 3, 4, 5, 6],
      requiredDaysPerSemester: 100,
    },
  };

  const semesters = [1, 2];
  const weekdayNames = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
  const weekdayShort = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
  const boundaryTypes = Object.values(courseRules).map((rule) => rule.boundaryType);
  const blockingTypes = ["Férias Docentes", "Planejamento", "Feriado Nacional", "Feriado Estadual", "Feriado Municipal", "Recesso", "Recesso institucional"];
  // Nomes antigos de tipos, convertidos ao ler dados gravados antes da mudança.
  const renamedTypes = { "Feriado Estadual/Local": "Feriado Estadual" };
  // Etapas em que o campus altera o calendário (as mesmas de public/workflow.js).
  const editableStatuses = ["Em edição", "Devolvido pela Reitoria", "Correção pedida pelo COEPE", "Correção pedida pelo CONSUP"];

  // Datas em UTC para dar o mesmo resultado no navegador e no servidor, em qualquer fuso.
  function weekday(isoDate) {
    return new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  }

  function dateRange(start, end) {
    const dates = [];
    const current = new Date(`${start}T00:00:00Z`);
    const last = new Date(`${end}T00:00:00Z`);
    while (current <= last) {
      dates.push(current.toISOString().slice(0, 10));
      current.setUTCDate(current.getUTCDate() + 1);
    }
    return dates;
  }

  function addDays(isoDate, days) {
    const date = new Date(`${isoDate}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  // Eventos que valem para um campus: os de todos os campi e os daquele campus.
  function eventsForCampus(events, campus) {
    if (!campus || campus === allCampusesLabel) return events;
    return events.filter((event) => !event.campus || event.campus === campus);
  }

  function appliesToCourse(event, course) {
    return !event.course || event.course === course;
  }

  function semesterBoundaries(events, course, semester) {
    const boundaryType = courseRules[course].boundaryType;
    const dates = events
      .filter((event) => event.type === boundaryType && appliesToCourse(event, course) && (event.semester || 1) === semester)
      .flatMap((event) => [event.start, event.end])
      .sort();
    return { start: dates[0] || null, end: dates[dates.length - 1] || null };
  }

  function isSwap(event) {
    return Boolean(eventTypes[event.type]?.swap && event.swapDate);
  }

  // Início/Fim de aulas cadastrado como período aparece só no primeiro e no último dia:
  // os dias entre eles são letivos ou não conforme a regra de cada curso, não pelo evento.
  function isBoundary(event) {
    return boundaryTypes.includes(event.type);
  }

  // Dias em que o evento é mostrado no calendário (a reposição de uma troca é tratada à parte).
  function shownDates(event) {
    if (isBoundary(event)) return event.start === event.end ? [event.start] : [event.start, event.end];
    return dateRange(event.start, event.end);
  }

  function isShownOn(event, isoDate) {
    if (isBoundary(event)) return isoDate === event.start || isoDate === event.end;
    return isoDate >= event.start && isoDate <= event.end;
  }

  // Tipos em que "Conta como dia letivo" pode ser marcado. Início/Fim de aulas fica de fora:
  // ele só delimita o semestre, e marcá-lo somaria todos os dias do período, fins de semana inclusive.
  function canCountAsSchoolDay(type) {
    const config = eventTypes[type];
    return Boolean(config && !config.alwaysNonSchoolDay && !config.swap && !config.informational && !boundaryTypes.includes(type));
  }

  // Eventos que acrescentam dias letivos; ignora a marcação em tipos que não a aceitam (dados antigos).
  function addsSchoolDays(event) {
    return Boolean(event.affectsSchoolDay && !isSwap(event) && canCountAsSchoolDay(event.type));
  }

  // Dias letivos de um curso em um semestre: dias permitidos entre o início e o fim das aulas
  // daquele semestre, menos os eventos que bloqueiam, mais os que contam como dia letivo e,
  // por último, as trocas (o dia original sai e o dia de reposição entra).
  // Também devolve o que cada evento tirou ou acrescentou, para explicar a contagem.
  function countCourseSchoolDays(events, course, semester) {
    const rule = courseRules[course];
    const dates = new Set();
    const removed = [];
    const added = [];
    const { start, end } = semesterBoundaries(events, course, semester);
    if (!start || !end) return { total: 0, base: 0, dates, start, end, removed, added };
    const inSemester = (date) => date >= start && date <= end;
    const remove = (date, event) => {
      if (inSemester(date) && dates.delete(date)) removed.push({ date, event });
    };
    const add = (date, event) => {
      if (inSemester(date) && !dates.has(date)) {
        dates.add(date);
        added.push({ date, event });
      }
    };

    dateRange(start, end).forEach((date) => {
      if (rule.allowedWeekdays.includes(weekday(date))) dates.add(date);
    });
    const base = dates.size;
    events
      .filter((event) => !event.affectsSchoolDay && blockingTypes.includes(event.type) && appliesToCourse(event, course))
      .forEach((event) => dateRange(event.start, event.end).forEach((date) => remove(date, event)));
    events
      .filter((event) => addsSchoolDays(event) && appliesToCourse(event, course))
      .forEach((event) => dateRange(event.start, event.end).forEach((date) => add(date, event)));
    events
      .filter((event) => isSwap(event) && appliesToCourse(event, course))
      .forEach((event) => {
        remove(event.start, event);
        add(event.swapDate, event);
      });

    return { total: dates.size, base, dates, start, end, removed, added };
  }

  // Dia da semana cujo horário é dado numa data letiva: o "Com aulas de" de um ajuste de horário,
  // sábado letivo ou reposição de troca; sem ele, a reposição segue o dia que deixou de ser letivo,
  // e os demais dias seguem o próprio dia da semana.
  function classesWeekday(events, course, date) {
    let result = weekday(date);
    events.forEach((event) => {
      if (!eventTypes[event.type]?.classesOf || !appliesToCourse(event, course)) return;
      if (eventTypes[event.type].swap) {
        if (event.swapDate === date) result = event.classesOf || weekday(event.start);
      } else if (event.classesOf && date >= event.start && date <= event.end) {
        result = event.classesOf;
      }
    });
    return result;
  }

  // Quantas aulas de cada dia da semana há num conjunto de datas letivas.
  function weekdayCounts(events, course, dates) {
    const counts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    dates.forEach((date) => {
      counts[classesWeekday(events, course, date)] += 1;
    });
    return counts;
  }

  // Faixa de aulas de cada dia da semana num semestre balanceado: os dias letivos exigidos
  // divididos igualmente pelos dias da semana do curso. Técnico: 100 / 5 = 20 de cada.
  // Graduação: 100 / 6 = 16 a 17 (quatro dias com 17 e dois com 16).
  function weekdayRange(course) {
    const rule = courseRules[course];
    const share = rule.requiredDaysPerSemester / rule.allowedWeekdays.length;
    const min = Math.floor(share);
    const max = Math.ceil(share);
    return { min, max, label: min === max ? `${min}` : `${min} a ${max}` };
  }

  // Distribuição do semestre por dia da semana, para os responsáveis balancearem o calendário.
  // diff: quanto o dia está abaixo (negativo) ou acima (positivo) da faixa.
  // "outside" são aulas em dias da semana que o curso não tem (ex.: sábado do Técnico sem "Com aulas de").
  // excess: dias letivos a mais (positivo) ou a menos (negativo) que o exigido no semestre;
  // removeFrom / addTo: dias da semana de onde tirar ou onde acrescentar para fechar sem desbalancear.
  function weekdayDistribution(events, course, semester) {
    const rule = courseRules[course];
    const { min, max, label } = weekdayRange(course);
    const result = countCourseSchoolDays(events, course, semester);
    const counts = weekdayCounts(events, course, result.dates);
    const days = rule.allowedWeekdays.map((day) => {
      const count = counts[day];
      return { weekday: day, count, diff: count < min ? count - min : count > max ? count - max : 0 };
    });
    const outside = [0, 1, 2, 3, 4, 5, 6].filter((day) => !rule.allowedWeekdays.includes(day) && counts[day]).map((day) => ({ weekday: day, count: counts[day] }));
    const excess = result.total - rule.requiredDaysPerSemester;
    const highest = Math.max(...days.map((item) => item.count));
    const lowest = Math.min(...days.map((item) => item.count));
    const removeFrom = excess > 0 ? days.filter((item) => item.count === highest && item.count > min).map((item) => item.weekday) : [];
    const addTo = excess < 0 ? days.filter((item) => item.count === lowest && item.count < max).map((item) => item.weekday) : [];
    return { min, max, label, days, outside, total: result.total, excess, removeFrom, addTo, ok: days.every((item) => !item.diff) && !outside.length };
  }

  function courseSchoolDates(events, course) {
    return new Set(semesters.flatMap((semester) => [...countCourseSchoolDays(events, course, semester).dates]));
  }

  function formatShort(isoDate) {
    return isoDate.split("-").reverse().join("/");
  }

  // Avisos para conferir antes de publicar ou enviar: não bloqueiam, só apontam o que
  // provavelmente está errado. Recebe os eventos já filtrados para o campus.
  function reviewWarnings(events) {
    const warnings = [];
    Object.keys(courseRules).forEach((course) => {
      const bounds = semesters.map((semester) => semesterBoundaries(events, course, semester));
      bounds.forEach((bound, index) => {
        if (!bound.start) warnings.push(`${course} ${semesters[index]}º semestre: falta cadastrar o início e o fim das aulas.`);
        else if (bound.start === bound.end) warnings.push(`${course} ${semesters[index]}º semestre: só há uma data de início/fim (${formatShort(bound.start)}). Cadastre as duas.`);
      });
      bounds.forEach((bound, index) => {
        if (!bound.start || bound.start === bound.end) return;
        const label = `${course} ${semesters[index]}º semestre`;
        const distribution = weekdayDistribution(events, course, semesters[index]);
        distribution.days
          .filter((item) => item.diff)
          .forEach((item) => {
            const amount = Math.abs(item.diff);
            const limit = distribution.min === distribution.max ? ` para ${distribution.min}` : item.diff < 0 ? `; o mínimo é ${distribution.min}` : `; o máximo é ${distribution.max}`;
            warnings.push(`${label}: ${item.count} aulas de ${weekdayNames[item.weekday]} (${item.diff < 0 ? "faltam" : "sobram"} ${amount}${limit}).`);
          });
        const names = (list) => list.map((day) => weekdayNames[day]).join(", ");
        if (distribution.removeFrom.length) {
          warnings.push(`${label}: ${distribution.total} dias letivos. Para fechar ${courseRules[course].requiredDaysPerSemester} sem desbalancear, tire ${distribution.excess} dia(s) entre: ${names(distribution.removeFrom)}.`);
        }
        if (distribution.addTo.length) {
          warnings.push(`${label}: ${distribution.total} dias letivos. Para fechar ${courseRules[course].requiredDaysPerSemester} sem desbalancear, acrescente ${-distribution.excess} dia(s) com aulas de: ${names(distribution.addTo)}.`);
        }
        distribution.outside.forEach((item) =>
          warnings.push(`${label}: ${item.count} dia(s) letivo(s) em ${weekdayNames[item.weekday]} sem "Com aulas de". Informe a qual dia da semana correspondem.`),
        );
      });
      if (bounds[0].end && bounds[1].start && bounds[1].start <= bounds[0].end) {
        warnings.push(`${course}: o 2º semestre começa (${formatShort(bounds[1].start)}) antes de terminar o 1º (${formatShort(bounds[0].end)}).`);
      }
    });

    const counts = Object.keys(courseRules).flatMap((course) => semesters.map((semester) => ({ course, ...countCourseSchoolDays(events, course, semester) })));
    events.forEach((event) => {
      const courses = Object.keys(courseRules).filter((course) => appliesToCourse(event, course));
      if (event.type === "Sábado Letivo" && weekday(event.start) !== 6) {
        warnings.push(`"${event.title}" (${formatShort(event.start)}) é um Sábado Letivo que não cai num sábado.`);
      }
      if (isSwap(event)) {
        const relevant = counts.filter((item) => courses.includes(item.course));
        const restored = relevant.filter((item) => item.added.some((entry) => entry.event === event));
        const taken = relevant.filter((item) => item.removed.some((entry) => entry.event === event));
        if (!taken.length) warnings.push(`Troca "${event.title}": ${formatShort(event.start)} já não era dia letivo, então a troca não tira aula.`);
        courses.forEach((course) => {
          if (taken.some((item) => item.course === course) && !restored.some((item) => item.course === course)) {
            warnings.push(`Troca "${event.title}": ${formatShort(event.swapDate)} já é letivo (ou está fora do semestre) no ${course}, então a troca tira um dia dele.`);
          }
        });
        return;
      }
      if (addsSchoolDays(event)) {
        const changed = counts.some((item) => courses.includes(item.course) && item.added.some((entry) => entry.event === event));
        if (!changed) warnings.push(`"${event.title}" (${formatShort(event.start)}) está marcado como dia letivo, mas não altera a contagem (fora dos semestres ou já era letivo).`);
      }
    });

    const seen = new Map();
    events.forEach((event) => {
      const key = `${event.type}|${event.start}|${event.campus || ""}`;
      if (seen.has(key)) warnings.push(`Há mais de um "${event.type}" em ${formatShort(event.start)}: "${seen.get(key)}" e "${event.title}".`);
      else seen.set(key, event.title);
    });
    return warnings;
  }

  // Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher).
  function easterDate(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  // Feriados nacionais (e o estadual de MS) de um ano civil, para a Reitoria conferir e incluir.
  function nationalHolidays(year) {
    const easter = easterDate(year);
    const fixed = (monthDay, title, type = "Feriado Nacional") => ({ date: `${year}-${monthDay}`, title, type });
    const movable = (offset, title) => ({ date: addDays(easter, offset), title, type: "Feriado Nacional" });
    return [
      fixed("01-01", "Confraternização Universal"),
      movable(-48, "Carnaval (ponto facultativo)"),
      movable(-47, "Carnaval (ponto facultativo)"),
      movable(-2, "Paixão de Cristo"),
      fixed("04-21", "Tiradentes"),
      fixed("05-01", "Dia do Trabalho"),
      movable(60, "Corpus Christi (ponto facultativo)"),
      fixed("09-07", "Independência do Brasil"),
      fixed("10-11", "Criação do Estado de Mato Grosso do Sul", "Feriado Estadual"),
      fixed("10-12", "Nossa Senhora Aparecida"),
      fixed("11-02", "Finados"),
      fixed("11-15", "Proclamação da República"),
      fixed("11-20", "Dia Nacional de Zumbi e da Consciência Negra"),
      fixed("12-25", "Natal"),
    ].sort((first, second) => first.date.localeCompare(second.date));
  }

  // Feriados que caem dentro de um período (que pode atravessar o ano civil).
  function holidaysInPeriod(start, end) {
    const years = [];
    for (let year = Number(start.slice(0, 4)); year <= Number(end.slice(0, 4)); year += 1) years.push(year);
    return years.flatMap(nationalHolidays).filter((holiday) => holiday.date >= start && holiday.date <= end);
  }

  // Exatamente o número exigido de dias letivos em cada semestre de cada curso.
  function meetsSchoolDayRules(events) {
    return Object.keys(courseRules).every((course) =>
      semesters.every((semester) => countCourseSchoolDays(events, course, semester).total === courseRules[course].requiredDaysPerSemester),
    );
  }

  return {
    allCampusesLabel,
    eventTypes,
    courseRules,
    semesters,
    boundaryTypes,
    editableStatuses,
    renamedTypes,
    isSwap,
    isBoundary,
    shownDates,
    isShownOn,
    canCountAsSchoolDay,
    weekday,
    dateRange,
    addDays,
    eventsForCampus,
    semesterBoundaries,
    countCourseSchoolDays,
    courseSchoolDates,
    classesWeekday,
    weekdayCounts,
    weekdayDistribution,
    weekdayRange,
    weekdayNames,
    weekdayShort,
    meetsSchoolDayRules,
    reviewWarnings,
    easterDate,
    nationalHolidays,
    holidaysInPeriod,
  };
})();

if (typeof module !== "undefined") module.exports = calendarRules;
