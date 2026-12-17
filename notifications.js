// Avisos por e-mail a cada movimentação do fluxo do calendário.
//
// Cada aviso vira uma mensagem por destinatário na caixa de saída (tabela notifications),
// visível ao Administrador. O envio de verdade depende de MAIL_TRANSPORT:
//   (vazio)  nada é enviado; as mensagens ficam "pendente" na caixa de saída.
//   log      escreve as mensagens no log do servidor e as marca como "enviado" (para testes).
//   gmail    reservado para a API do Gmail (Google Workspace): implemente sendWithGmail.
const db = require("./db");

const appUrl = (process.env.APP_URL || "").replace(/\/+$/, "");
const mailTransport = process.env.MAIL_TRANSPORT || "";

// Destinatários de cada setor: os usuários cadastrados com aquele perfil.
function recipients(sector, { campus = null, email = null } = {}) {
  if (email) return [email];
  const users = db.listUsers();
  if (sector === "CAMPUS") return users.filter((user) => user.role === "CAMPUS" && user.campus === campus).map((user) => user.email);
  if (sector === "REITORIA") return users.filter((user) => user.role === "REITORIA").map((user) => user.email);
  if (sector === "ASCOM") return users.filter((user) => user.role === "ASCOM").map((user) => user.email);
  return [];
}

function formatDate(isoDate) {
  return isoDate ? isoDate.split("-").reverse().join("/") : "";
}

// Monta o texto e grava uma mensagem por destinatário. Não envia na hora: deliverPending faz isso.
// lines: parágrafos do corpo; deadline: prazo da etapa (AAAA-MM-DD) ou null.
function notify({ yearId, yearLabel, sector, campus = null, email = null, subject, lines, deadline = null }) {
  const to = [...new Set(recipients(sector, { campus, email }))];
  const prefix = `[Calendário IFMS ${yearLabel}]`;
  const fullSubject = `${prefix} ${subject}${deadline ? ` · prazo ${formatDate(deadline)}` : ""}`;
  const body = [
    ...lines,
    deadline ? `Prazo: ${formatDate(deadline)}.` : "",
    appUrl ? `Acesse o sistema: ${appUrl}` : "Acesse o Sistema de Calendário Acadêmico do IFMS.",
    "Mensagem automática do Sistema de Calendário Acadêmico do IFMS. Não responda este e-mail.",
  ]
    .filter(Boolean)
    .join("\n\n");
  to.forEach((address) => db.addNotification({ yearId, to: address, sector, subject: fullSubject, body, deadline }));
  if (to.length) setImmediate(() => deliverPending().catch((error) => console.warn(`Envio de e-mails: ${error.message}`)));
  return to.length;
}

// Ponto de ligação com a API do Gmail. Ao configurar, envie { to, subject, body } e resolva
// a promessa quando o Google aceitar a mensagem; um erro deixa a mensagem como "erro".
async function sendWithGmail() {
  throw new Error("Envio pelo Gmail ainda não configurado.");
}

let delivering = false;

async function deliverPending() {
  if (!mailTransport || delivering) return;
  delivering = true;
  try {
    for (const message of db.listNotifications({ status: "pendente", limit: 100 }).reverse()) {
      try {
        if (mailTransport === "log") console.log(`E-mail para ${message.to}: ${message.subject}`);
        else if (mailTransport === "gmail") await sendWithGmail(message);
        else throw new Error(`MAIL_TRANSPORT desconhecido: ${mailTransport}`);
        db.markNotification(message.id, { status: "enviado" });
      } catch (error) {
        db.markNotification(message.id, { status: "erro", error: error.message.slice(0, 300) });
      }
    }
  } finally {
    delivering = false;
  }
}

module.exports = { notify, deliverPending, mailTransport };
