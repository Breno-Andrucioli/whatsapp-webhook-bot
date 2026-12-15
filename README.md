# Robô de WhatsApp oficial (Cloud API) — webhook pronto

Recebe as mensagens do seu número do WhatsApp Business pela **API oficial da Meta**, guarda tudo num banco,
responde sozinho e deixa você enviar mensagens por uma API simples. Feito para rodar na Railway com um clique.

**O que já vem pronto**

- **Webhook verificado e assinado.** Responde à verificação da Meta e confere a assinatura de cada evento
  (`X-Hub-Signature-256`). Evento sem assinatura válida é recusado.
- **Caixa de entrada.** Toda mensagem recebida fica guardada, uma vez só: a Meta reenvia eventos, e o robô
  descarta as repetições.
- **Resposta automática.** O texto é você quem escolhe. Vai no máximo **uma vez por pessoa a cada N horas**,
  para não repetir a mesma resposta e para não entrar em pingue-pongue com outro robô.
- **SAIR / VOLTAR.** A pessoa sai da lista mandando SAIR (ou PARAR, STOP…) e volta mandando VOLTAR, com
  confirmação. Vale a mensagem inteira: "vou sair da loja agora" não tira ninguém da lista.
- **API de envio.** Manda texto ou modelo aprovado (template). Quem pediu para sair é bloqueado, salvo quando
  você força.
- **Funciona com nome de usuário do WhatsApp.** Quem esconde o telefone chega só com um ID da Meta. O robô
  recebe, responde e respeita o SAIR do mesmo jeito.
- **Status de entrega.** Registra enviado, entregue, lido e falhou. Na falha, o **motivo da Meta** vai para o
  log (`❌ mensagem NÃO entregue … código 131049: …`).
- **Repasse.** Opcional: cada mensagem e cada status é encaminhado para o seu sistema, assinado.
- **Privacidade.** O log mostra o telefone mascarado. Com `STORE_MESSAGE_CONTENT=false`, o robô não guarda
  nome nem texto das mensagens.

---

## 1. Instalar na Railway

1. Crie o projeto pelo template, ou faça o deploy deste repositório e adicione um **PostgreSQL** ao projeto.
2. No serviço do robô, aba **Variables**:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `NODE_ENV` = `production`
   - `WA_VERIFY_TOKEN`: invente um texto longo e aleatório; ele vai também na Meta.
   - `API_KEY`: outro texto longo e aleatório, para usar a API.
   - `AUTO_REPLY_TEXT`: a resposta automática, se quiser.

   As outras variáveis da Meta entram no passo 2. A lista completa está no `.env.example`.
3. Em **Settings → Networking**, gere um domínio público. O endereço do webhook vai ser
   `https://SEU-DOMINIO/webhook`.

As tabelas do banco são criadas sozinhas quando o robô inicia.

## 2. Configurar na Meta (developers.facebook.com)

Você precisa de um **app do tipo Empresa** com o produto **WhatsApp** e um número registrado na Cloud API.

1. **Chave secreta:** em Configurações do app → Básico → **Chave Secreta do Aplicativo**. Copie para
   `WA_APP_SECRET`.
2. **Token permanente:** no Gerenciador de Negócios → Usuários do sistema, crie um usuário, dê a ele acesso
   ao app e à conta do WhatsApp e gere um token com as permissões `whatsapp_business_messaging` e
   `whatsapp_business_management`. Copie para `WA_TOKEN`. O token temporário da tela de teste vence em 24h.
3. **Número:** em WhatsApp → Configuração da API, copie a **Identificação do número de telefone** para
   `WA_PHONE_NUMBER_ID`.
4. **Webhook:** em WhatsApp → Configuração, cole a URL `https://SEU-DOMINIO/webhook` e o mesmo
   `WA_VERIFY_TOKEN` e clique em **Verificar e salvar**. Depois, em "Campos do webhook", **assine `messages`**.
5. **⚠️ O passo que todo mundo esquece: ligar a conta do WhatsApp ao app.** Sem isso, a verificação funciona
   mas **nenhuma mensagem chega**. Rode uma vez, trocando `WABA_ID` pelo ID da conta do WhatsApp Business:

   ```bash
   curl -X POST "https://graph.facebook.com/v23.0/WABA_ID/subscribed_apps" \
        -H "Authorization: Bearer SEU_WA_TOKEN"
   ```

   Para conferir, faça o mesmo pedido com `GET`: o seu app tem de aparecer na lista. Não se guie pela tela
   "Verifique webhooks de teste" da Meta: ela mostra a mensagem mesmo quando o robô não a recebe.
6. **Publicar:** coloque o app em modo **Publicado**, com política de privacidade preenchida. Em modo de
   desenvolvimento, a Meta
   limita o envio a destinatários cadastrados. Dá para testar assim, com o número de teste gratuito dela.

**Teste:** mande "oi" para o número. A mensagem aparece em `GET /api/messages`, e o log mostra
`💬 WhatsApp: mensagem de 5511*******77`.

## 3. Usar a API

Toda chamada leva o cabeçalho `Authorization: Bearer SUA_API_KEY`. Telefones vão com DDI, só números
(`5511999998888`). Onde vai um telefone, também vale o ID de usuário (`BR.1234…`).

### Enviar texto

```bash
curl -X POST https://SEU-DOMINIO/api/send \
  -H "Authorization: Bearer SUA_API_KEY" -H "Content-Type: application/json" \
  -d '{"to":"5511999998888","text":"Seu pedido saiu para entrega!"}'
```

Texto livre **só é entregue dentro de 24h** desde a última mensagem da pessoa. Fora dessa janela, use um modelo.

### Enviar modelo (template aprovado)

```bash
-d '{"to":"5511999998888","template":{"name":"pedido_enviado","language":"pt_BR","params":["Maria","#1234"]}}'
```

`params` preenche `{{1}}`, `{{2}}`… do corpo do modelo, na ordem.

### Respostas e regras

| Resposta | Quando |
|---|---|
| `200 {"ok":true,"id":"wamid…"}` | A Meta aceitou. A entrega de fato chega depois, como status. |
| `409` | A pessoa pediu SAIR. Para mensagem que ela mesma pediu (ex.: código de acesso), mande `"force": true`. |
| `502 {"erro":"código 131030: …"}` | A Meta recusou. O motivo vem no texto. |

### Ler e gerenciar

| Rota | O que faz |
|---|---|
| `GET /api/messages?since=2026-12-01&limit=50` | Mensagens recebidas, das mais novas para as mais antigas |
| `GET /api/sent?limit=50` | Envios e o status de cada um (`accepted`, `sent`, `delivered`, `read`, `failed`) |
| `GET /api/contacts/5511999998888` | Contato e se pediu para sair |
| `POST /api/contacts/5511999998888/opt-out` | Tira da lista manualmente |
| `POST /api/contacts/5511999998888/opt-in` | Volta para a lista manualmente |
| `GET /health` | Saúde do serviço e do banco (sem chave) |

## 4. Repasse para o seu sistema (opcional)

Com `FORWARD_URL`, cada evento é enviado por `POST` em JSON:

```json
{ "event": "message", "waMessageId": "wamid…", "phone": "5511999998888", "userId": "BR.1234…", "name": "Maria",
  "type": "text", "text": "Olá", "receivedAt": "2026-12-14T15:00:00.000Z", "action": "auto_reply" }
```

```json
{ "event": "status", "waMessageId": "wamid…", "phone": "5511999998888", "userId": null, "status": "failed", "error": "código 131049: …" }
```

`phone` vem `null` quando a pessoa esconde o telefone; nesse caso, use o `userId`.

`action` vale `opt_out`, `opt_in`, `auto_reply` ou `null`.

Com `FORWARD_SECRET`, o cabeçalho `X-Signature-256` traz `sha256=<HMAC-SHA256 do corpo>`. Confira antes de
confiar no conteúdo:

```js
const esperado = 'sha256=' + crypto.createHmac('sha256', FORWARD_SECRET).update(corpoCru).digest('hex');
```

Se o seu sistema estiver fora do ar, o robô registra o erro no log e segue normalmente. Ele não tenta de novo.

## 5. Bom saber

- **Brasil e o nono dígito:** em alguns números, a Meta informa o remetente **sem o 9** (ex.: `55119…` vira
  `5511…`). O robô guarda exatamente como a Meta mandou.
- **Sem telefone:** em `/api/messages` e `/api/sent`, o campo `phone` traz o ID de usuário enquanto o telefone
  não é conhecido. Quando a Meta informa os dois, o robô junta as fichas e passa a usar o telefone. Modelos de
  autenticação (código de acesso) exigem o telefone.
- **Modelos:** mensagens que a empresa inicia precisam de modelo aprovado e são cobradas pela Meta, por
  categoria (Utilidade, Marketing, Autenticação). Respostas dentro da janela de 24h são gratuitas.
- **Sem `WA_APP_SECRET` em produção, todo evento é recusado.** Sem a assinatura, qualquer pessoa poderia
  tirar contatos da lista ou fazer o seu número responder para quem ela escolhesse.
- **Rodar no seu computador:** `npm install` e `npm start`. Sem `DATABASE_URL`, os dados ficam em memória e
  somem ao reiniciar.
- **Testes:** `npm test`. Para testar também o PostgreSQL, defina `TEST_DATABASE_URL` com um banco
  **descartável**: o teste apaga as tabelas `wa_*`.

---

### English (summary)

Official WhatsApp Cloud API webhook bot for Railway. It verifies Meta's signature on every event, stores
inbound messages with de-duplication, and sends a rate-limited auto-reply (once per contact every N hours).
It handles opt-out/opt-in keywords (STOP/START), offers a send API for text and templates that respects
opt-outs, tracks delivery status and logs Meta's failure reason, and can forward events to your own system
with an HMAC signature. Configure it with the variables in `.env.example`.

Don't forget to subscribe your WABA to the app (`POST /{WABA_ID}/subscribed_apps`). Without it, no messages
arrive.
