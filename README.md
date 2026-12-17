# Sistema de Calendário Acadêmico IFMS

Protótipo web para gerenciamento do calendário acadêmico do IFMS.

## Requisitos

- Node.js 22.13 ou superior (usa o módulo nativo `node:sqlite`, sem dependências externas).

## Configuração

1. No [Google Cloud Console](https://console.cloud.google.com/apis/credentials), crie um **ID do cliente OAuth** do tipo **Aplicativo da Web**.
   Em **Origens JavaScript autorizadas**, adicione `http://localhost:3001` e `http://localhost`.
2. Copie `.env.example` para `.env` e preencha:
   - `GOOGLE_CLIENT_ID`: o ID do cliente criado no passo anterior.
   - `ADMIN_EMAIL`: e-mail `@ifms.edu.br` do primeiro administrador. Ele é cadastrado ao iniciar o servidor apenas enquanto o banco não tiver nenhum administrador; depois disso, administradores são geridos só pela tela **Usuários**.

## Como executar

```bash
npm run dev
```

Depois acesse:

```txt
http://localhost:3001
```

## Testes

```bash
npm test          # regras, importação, armazenamento e API (servidor e banco temporários)
npm run test:ui   # telas no Chrome sem janela, inclusive no tamanho de celular (pulado se não houver Chrome)
```

Roda as regras de contagem de dias letivos e a API inteira (permissões, publicação, aprovação, trocas e anos letivos) contra um servidor com banco temporário. Não usa nem altera `data/calendar.db`.

## Docker

Com o `.env` preenchido (`GOOGLE_CLIENT_ID` é obrigatório):

```bash
docker compose up -d --build
```

- O banco fica no volume `calendario-data`, montado em `/app/data`. Ele sobrevive a atualizações do container.
- **Em outro PaaS ou orquestrador, monte um volume persistente em `/app/data`** e rode **uma só instância** (o SQLite é um arquivo). Sem volume, o banco é apagado a cada deploy: o servidor avisa no log ao iniciar e o painel do Administrador mostra "Disco persistente: Não" com um aviso em destaque.
- A porta é publicada em `127.0.0.1:3001`, ou seja, só o próprio servidor (o proxy HTTPS) acessa o container. Se o proxy estiver em outra máquina, defina `HOST_BIND=0.0.0.0`; para mudar a porta, `HOST_PORT`.
- `COOKIE_SECURE` vale `1` por padrão: sirva o sistema por HTTPS (por exemplo, atrás de um proxy reverso como Nginx ou Traefik).
- `DEV_LOGIN` nunca é repassado ao container, e o servidor o recusa com `NODE_ENV=production`. Ali o login é sempre pelo Google.
- O container roda sem root, com sistema de arquivos somente leitura (exceto o volume do banco), sem capabilities e com limite de memória.
- Em produção, adicione a URL pública do sistema (ex.: `https://calendario.ifms.edu.br`) às origens autorizadas do Client ID no Google Cloud Console.

Atualizar após mudanças no código:

```bash
git pull && docker compose up -d --build
```

Cópia de segurança do banco: pelo sistema, o Administrador usa **Dashboard → Administração → Baixar cópia do banco** (o download fica registrado na auditoria). Pelo servidor:

```bash
docker compose cp calendario:/app/data/calendar.db ./backup-calendar.db
```

## Segurança

- Login só com conta Google do domínio `ifms.edu.br` (claim `hd` do token, configurável em `GOOGLE_HOSTED_DOMAIN`) e cadastrada no banco.
- O token do Google é validado no servidor (assinatura, emissor, Client ID, validade e e-mail verificado).
- **Privacidade (LGPD)**: aviso em `/privacidade`, sem login (texto a validar pelo encarregado de dados do IFMS). O prazo de guarda da auditoria é definido em `AUDIT_RETENTION_DAYS` (em dias; vazio ou 0 mantém tudo). Com prazo definido, o servidor apaga os registros mais antigos ao iniciar e uma vez por dia.
- Sessão em cookie `HttpOnly`, `SameSite=Lax` e, com `COOKIE_SECURE=1`, `Secure` com prefixo `__Host-`; o banco guarda só o hash do token.
- Escritas na API exigem JSON (proteção contra CSRF) e há limite de 20 tentativas de login a cada 5 minutos por IP.
- Cabeçalhos de segurança: CSP, `X-Frame-Options`, `nosniff`, `Referrer-Policy` e HSTS (com `COOKIE_SECURE=1`).
- Todas as regras do calendário (quem inclui, altera, envia, aprova e publica) são conferidas no servidor, inclusive a contagem de 100 dias letivos antes do envio. O navegador só esconde os botões.

## Acesso

- O login é feito com a conta Google institucional.
- Só entra quem estiver cadastrado no banco (`data/calendar.db`). Os demais recebem a mensagem de acesso não autorizado.
- O perfil (Reitoria, Campus, Ascom, Relator ou Administrador) e o campus vêm do cadastro no banco.
- **Relatores** do COEPE e do CONSUP são cadastrados pela Reitoria ao enviar o calendário ao conselho, com acesso até o fim do prazo da análise (15 dias, prorrogável). Depois disso o login é recusado e a sessão aberta deixa de valer.
- Somente o Administrador cadastra, altera e remove usuários, pela tela **Usuários**. São aceitos apenas e-mails `@ifms.edu.br`, e usuários do perfil Campus precisam ter um campus.
- Para desenvolvimento sem Google, defina `DEV_LOGIN=1` no `.env`: a tela de login passa a aceitar o e-mail digitado (ele ainda precisa estar cadastrado). Nunca habilite em produção.

## Funcionalidades já prototipadas

- Vários anos letivos, criados pela Reitoria, com opção de copiar os eventos de um ano anterior. O período pode ser corrigido e o ano excluído enquanto a base não foi publicada (depois disso, só o Administrador exclui, e nunca após a publicação final).
- Lista dos 13 campi do IFMS em ordem alfabética.
- Filtro por campus e por tipo de evento.
- Eventos da Reitoria (calendário base) para todos os campi ou para um campus específico.
- Eventos do campus, incluindo feriados municipais (cadastrados pela Reitoria ou pelo próprio campus) e trocas de dia letivo (um dia deixa de ser letivo e outro passa a ser).
- Se a Reitoria inclui, altera ou remove um evento de um campus em análise na Reitoria, o calendário é devolvido ao campus para revisar a contagem. Com os conselhos, a Ascom ou publicado, o calendário do campus não pode ser alterado.
- Inclusão de eventos por dia único ou intervalo de datas, inclusive com duplo clique no dia.
- Visualização anual e mensal.
- Arrastar e soltar eventos.
- Totais e validações acadêmicas.
- **Fluxo do calendário** (etapas em `public/workflow.js`), com status, setor responsável e prazo de cada campus:
  1. Reitoria publica a base; cada campus tem 30 dias para montar e enviar.
  2. Reitoria analisa (pode devolver ao campus com motivo, 5 dias para corrigir) e envia **todos os campi** ao relator do COEPE (15 dias).
  3. O relator aprova ou pede correção direto ao campus (5 dias); o campus reenvia ao mesmo relator.
  4. Com todos aprovados no COEPE, a Reitoria envia ao relator do CONSUP (mesmo esquema).
  5. Aprovado no CONSUP, o calendário vai para a Ascom, que publica campus a campus. Com todos publicados, o ano fica travado.
- **Avisos por e-mail** a cada movimentação, para o setor que recebe o calendário, com o prazo. Ficam na caixa de saída (tela Usuários) até `MAIL_TRANSPORT` ser configurado; o envio pela API do Gmail entra em `notifications.js` (`sendWithGmail`).
- Relatórios em CSV, comparação entre campi e impressão paisagem.
- Auditoria gravada pelo servidor.
- **Importar planilha** (CSV): a planilha exportada pelo sistema ou o modelo baixado na janela de importação. Mostra uma prévia com o erro de cada linha e o que já existe no ano; grava tudo ou nada, com as mesmas regras do cadastro manual.
- Tela **Eventos**: todos os eventos do ano em tabela, com busca e filtro por tipo.
- **Detalhe da contagem**: em cada semestre, os dias descontados e acrescentados (e por qual evento) e os dias letivos por mês.
- **Conferência do calendário**: avisos de semestre sem início/fim, semestres sobrepostos, sábado letivo fora do sábado, eventos que não alteram a contagem, duplicados e trocas que não repõem aula. Aparecem no Dashboard e antes de publicar a base.
- **Sugerir feriados**: feriados nacionais (inclusive Carnaval, Paixão e Corpus Christi) e o feriado estadual de MS do período, incluídos de uma vez.
- **Histórico** de todas as etapas de cada campus.
- **Guia de uso** em `/ajuda`, sem login, com o passo a passo da Reitoria e do Campus (link no menu e na tela de login). Ao mudar uma tela ou regra, atualize também `public/ajuda.html`.
- **Calendário público** em `/publico`, sem login, com os calendários dos campi já publicados pela Ascom e arquivo `.ics` para importar no Google Agenda.
- **Calendário oficial (PDF)** em `/impressao?ano=…&campus=…`: reproduz o modelo do IFMS em folhas A4 (lista por mês separada por semestre, com dias letivos, e calendário colorido com a legenda oficial). Abre pela tela Relatórios ou pela página pública; salve com "Salvar como PDF" na janela de impressão.
- **Recesso institucional**: recesso lançado pela Reitoria na base, para todos os campi (ex.: Carnaval, emenda de feriado). O Recesso do campus continua para os recessos locais.
- Tipos informativos, que não alteram a contagem: **Ajuste de horário**, **Prazo ou atividade** (base) e **Atividade do campus**.

## Dados

Tudo fica no banco SQLite (`data/calendar.db`): usuários, sessões, anos letivos, eventos, status dos campi, histórico de aprovação e auditoria. No navegador ficam só preferências de tela (ano, campus, mês e filtro selecionados).

As regras de tipos de evento e de contagem de dias letivos ficam em `public/rules.js`, usado pelo navegador e pelo servidor.
