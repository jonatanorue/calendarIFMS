// Fluxo do calendário de cada campus, compartilhado entre o navegador e o servidor:
// em qual etapa está, com qual setor e qual o prazo.
//
// Reitoria publica a base → campus monta e envia → Reitoria analisa e envia todos os campi ao
// relator do COEPE → (correções vão direto ao campus, que reenvia ao mesmo relator) → Reitoria
// envia todos ao relator do CONSUP (mesmo esquema) → Ascom analisa e publica no site.
const calendarWorkflow = (() => {
  const sectors = {
    CAMPUS: "Campus",
    REITORIA: "Reitoria",
    COEPE: "Relator do COEPE",
    CONSUP: "Relator do CONSUP",
    ASCOM: "Ascom",
  };

  // deadlineDays: prazo da etapa, contado a partir da entrada nela. null: sem prazo.
  // editable: o campus pode alterar os eventos nesta etapa.
  const statuses = {
    EDITING: { label: "Em edição", sector: "CAMPUS", deadlineDays: 30, editable: true },
    RETURNED: { label: "Devolvido pela Reitoria", sector: "CAMPUS", deadlineDays: 5, editable: true },
    REITORIA: { label: "Em análise na Reitoria", sector: "REITORIA", deadlineDays: null },
    COEPE: { label: "Com o relator do COEPE", sector: "COEPE", deadlineDays: 15, council: "COEPE" },
    COEPE_FIX: { label: "Correção pedida pelo COEPE", sector: "CAMPUS", deadlineDays: 5, editable: true, council: "COEPE" },
    COEPE_OK: { label: "Aprovado no COEPE", sector: "REITORIA", deadlineDays: null },
    CONSUP: { label: "Com o relator do CONSUP", sector: "CONSUP", deadlineDays: 15, council: "CONSUP" },
    CONSUP_FIX: { label: "Correção pedida pelo CONSUP", sector: "CAMPUS", deadlineDays: 5, editable: true, council: "CONSUP" },
    ASCOM: { label: "Na Ascom", sector: "ASCOM", deadlineDays: null },
    PUBLISHED: { label: "Publicado", sector: null, deadlineDays: null },
  };

  // Conselhos: de qual etapa os campi saem quando a Reitoria envia, onde ficam com o relator,
  // para onde vão ao pedir correção e para onde seguem quando o relator aprova.
  const councils = {
    COEPE: { label: "COEPE", from: "REITORIA", review: "COEPE", fix: "COEPE_FIX", approved: "COEPE_OK", reviewDays: 15 },
    CONSUP: { label: "CONSUP", from: "COEPE_OK", review: "CONSUP", fix: "CONSUP_FIX", approved: "ASCOM", reviewDays: 15 },
  };

  // Ordem das etapas, para mostrar o andamento.
  const order = ["EDITING", "RETURNED", "REITORIA", "COEPE", "COEPE_FIX", "COEPE_OK", "CONSUP", "CONSUP_FIX", "ASCOM", "PUBLISHED"];
  const byLabel = Object.fromEntries(Object.entries(statuses).map(([key, config]) => [config.label, key]));
  const editableStatuses = Object.values(statuses).filter((config) => config.editable).map((config) => config.label);

  // Nomes usados antes deste fluxo, convertidos ao abrir bancos antigos.
  const legacyStatuses = { Pendente: "Em análise na Reitoria", Aprovado: "Em análise na Reitoria", Rejeitado: "Devolvido pela Reitoria" };

  function keyOf(label) {
    return byLabel[label] || null;
  }

  function configOf(label) {
    return statuses[keyOf(label)] || null;
  }

  function sectorOf(label) {
    const sector = configOf(label)?.sector;
    return sector ? sectors[sector] : "-";
  }

  function addDays(isoDate, days) {
    const date = new Date(`${isoDate}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  // Prazo (data) de quem entra hoje na etapa; null quando a etapa não tem prazo.
  function deadlineFor(label, today) {
    const days = configOf(label)?.deadlineDays;
    return days ? addDays(today, days) : null;
  }

  // Dias até o prazo: positivo faltam, 0 vence hoje, negativo atrasado.
  function daysLeft(deadline, today) {
    if (!deadline) return null;
    return Math.round((new Date(`${deadline}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000);
  }

  function deadlineText(deadline, today) {
    const days = daysLeft(deadline, today);
    if (days === null) return "Sem prazo";
    const date = deadline.split("-").reverse().join("/");
    if (days > 1) return `${date} (faltam ${days} dias)`;
    if (days === 1) return `${date} (falta 1 dia)`;
    if (days === 0) return `${date} (vence hoje)`;
    return `${date} (atrasado ${-days} dia${days === -1 ? "" : "s"})`;
  }

  return {
    sectors,
    statuses,
    councils,
    order,
    editableStatuses,
    legacyStatuses,
    keyOf,
    configOf,
    sectorOf,
    addDays,
    deadlineFor,
    daysLeft,
    deadlineText,
  };
})();

if (typeof module !== "undefined") module.exports = calendarWorkflow;
