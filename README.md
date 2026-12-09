# Super 8 • Opção Quadras — versão atualizada

Projeto React + Vite + Supabase preparado a partir do ZIP enviado. Esta versão acrescenta cadastro com apelido/WhatsApp, pagamentos Pix/dinheiro, lista de espera com ofertas, bloqueio por dívida, grupos e classificação individual, mata-mata e funções Edge para WhatsApp.

> **Não substitua o banco de dados nem execute `supabase/schema.sql` em um projeto que já tem dados.** O arquivo `supabase/schema.sql` é apenas o schema-base original para instalações novas. Para o projeto existente, faça backup e aplique as migrações incrementais na ordem indicada abaixo. Nunca execute `supabase/schema.sql` em um banco já usado.

## 1. Instalação do site

1. Faça uma cópia de segurança do repositório atual.
2. Substitua os arquivos do projeto pelos deste ZIP, preservando os valores das variáveis de ambiente já configuradas.
3. Rode `npm install` e `npm run build` localmente.
4. Configure na Vercel as variáveis já usadas pelo projeto:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
5. Publique primeiro em um ambiente de teste/staging. Não faça a troca do site de produção antes de executar e validar a migração no Supabase.

## 2. Migração incremental no Supabase

1. Faça backup do banco pelo Supabase antes de qualquer mudança.
2. Abra Supabase → SQL Editor → New query.
3. Copie o conteúdo de `supabase/migrations/20261209_super8_upgrade.sql` e revise-o.
4. Execute uma vez no projeto existente.
5. Depois da migração principal, abra uma segunda consulta e execute `supabase/migrations/20261209_public_history_profiles.sql`.
6. Não execute `supabase/schema.sql` no banco existente.

As migrações são incrementais e não apagam as tabelas nem os registros existentes. Ainda assim, faça backup e teste primeiro: políticas, constraints e customizações locais podem diferir do ZIP recebido. A segunda migração cria views limitadas para exibir lista de inscritos e perfis públicos sem liberar e-mail, WhatsApp ou dados de pagamento para todos.

## 3. Regras implementadas no código

- Cadastro: primeiro nome/apelido, e-mail, WhatsApp, senha e consentimento para mensagens operacionais.
- Login: e-mail e senha.
- Perfil do jogador: apelido, foto de perfil (JPG/PNG/WEBP até 3 MB), e-mail e WhatsApp privados; o próprio usuário pode alterar a senha, mas ela nunca é exibida.
- Aba pública 'Histórico e jogadores' para participantes autenticados: torneios encerrados, partidas com resultado publicado, perfis públicos e estatísticas individuais.
- Lista de inscritos visível para todos os participantes autenticados, com foto, apelido e situação da vaga. E-mail, WhatsApp, método/estado de pagamento e pendências financeiras não são exibidos aos demais participantes.
- As vitórias em Super 8 são calculadas pelas finais vencidas em que o ID do atleta está associado à dupla. Jogos antigos sem IDs individuais associados aparecem no histórico geral, mas não podem ser atribuídos com segurança a um jogador.
- Capacidade: 24 atletas.
- Pix: reserva pendente com vencimento 5 minutos antes do início. Se não pago, a rotina cancela e libera a vaga.
- Dinheiro: reserva confirmada imediatamente; pagamento até 30 minutos após o administrador encerrar o torneio.
- Lista de espera: ordem de `created_at`; a oferta só é enviada quando faltarem 10 minutos para o início ou depois do início. Se a oferta for feita antes do início, a janela vai até 10 minutos depois do horário inicial; se já começou, a pessoa tem 10 minutos a partir da convocação. Se aceitar, a vaga fica confirmada e o pagamento vence 30 minutos após o encerramento.
- Não resposta/recusa: a vaga volta para a fila e a próxima pessoa é convocada.
- Dívida após o prazo: pagamento fica `overdue` e o perfil recebe `payment_blocked=true`; o administrador confirma o recebimento para regularizar.
- Fase de grupos: 3 grupos de 8, 7 rodadas de parceiros rotativos, duas partidas por grupo por rodada (42 partidas no total), partidas até 4 games. Cada atleta faz uma dupla diferente a cada rodada.
- Classificação: vitórias, saldo de games, games a favor; cinco melhores de cada grupo e melhor 6º colocado avançam.
- Mata-mata: 16 classificados são embaralhados em 8 duplas fixas; as 8 duplas disputam 4 jogos de quartas, depois 2 semifinais e a final. Jogos até 6 games.

### Pontos que precisam de decisão esportiva antes do uso oficial

- O formato não especificou um critério adicional quando dois atletas empatam exatamente em vitórias, saldo e games a favor. O aplicativo bloqueia a geração do mata-mata quando o empate afeta a linha de corte, em vez de inventar um desempate.
- A tela de placares exige que o vencedor alcance exatamente 4 games na fase de grupos ou 6 games no mata-mata; não há regra de tie-break/ vantagem configurada. Confirme a regra da quadra antes de usar em competição oficial.
- A geração de grupos e partidas é feita pelo administrador e não deve ser executada novamente depois que as partidas forem criadas.
- O botão “Encerrar torneio” é necessário para iniciar o prazo de 30 minutos das pendências em dinheiro/convocação. A automação não consegue adivinhar o momento real em que a última partida terminou.

## 4. WhatsApp oficial — necessário configurar antes de mensagens reais

As Edge Functions estão em `supabase/functions`:
- `waitlist-automation`: processa prazos e envia os templates de convocação.
- `whatsapp-webhook`: recebe respostas SIM/NÃO da Meta e confirma/recusa a vaga.

### 4.1 Criar e aprovar o template

Na conta Meta WhatsApp Manager, crie um template de utilidade com:
- Nome: `super8_vaga_lista_espera`
- Idioma: Português (Brasil) `pt_BR`
- Corpo com três parâmetros, por exemplo:
  `Olá {{1}}! Surgiu uma vaga no torneio {{2}}. Responda SIM para confirmar ou NÃO para recusar. Prazo de resposta: {{3}}. Se confirmar, o pagamento poderá ser feito até 30 minutos após o encerramento do torneio.`

A Meta precisa aprovar o template. A função espera três parâmetros no corpo. A pessoa responde escrevendo SIM ou NÃO; respostas também são aceitas por botões de resposta rápida se forem adicionados ao template.

### 4.2 Configurar secrets das Edge Functions

No Supabase → Edge Functions → Secrets, configure:
- `WHATSAPP_ACCESS_TOKEN` — token da Cloud API.
- `WHATSAPP_PHONE_NUMBER_ID` — ID do número de telefone da Cloud API.
- `WHATSAPP_VERIFY_TOKEN` — texto secreto escolhido por você para validar o webhook.
- `WHATSAPP_APP_SECRET` — App Secret do aplicativo Meta, usado para validar a assinatura dos webhooks recebidos.
- `WHATSAPP_API_VERSION` — versão Graph API atualmente habilitada para seu app, consultada no painel/documentação Meta.
- `WHATSAPP_WAITLIST_TEMPLATE` — `super8_vaga_lista_espera` (opcional; esse é o padrão).

`SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` são fornecidos no ambiente de Edge Functions do Supabase. Nunca coloque `service_role` no React, na Vercel como variável `VITE_`, no GitHub ou em mensagens.

### 4.3 Publicar as funções

Com Supabase CLI instalado e vinculado ao projeto:

```bash
supabase functions deploy waitlist-automation
supabase functions deploy whatsapp-webhook --no-verify-jwt
```

A URL de callback/webhook na Meta será:

`https://SEU_PROJECT_REF.supabase.co/functions/v1/whatsapp-webhook`

Use como token de verificação o mesmo valor configurado em `WHATSAPP_VERIFY_TOKEN`. Inscreva o campo `messages` no webhook do app Meta.

### 4.4 Agendar automação a cada minuto

Habilite as extensões `pg_cron`, `pg_net` e `supabase_vault`/Vault no Supabase. Guarde a service role key no Vault (nunca em texto público):

```sql
select vault.create_secret('COLE_A_SERVICE_ROLE_KEY_AQUI', 'super8_service_role_key');
```

Depois crie o agendamento, substituindo `SEU_PROJECT_REF`:

```sql
select cron.schedule(
  'super8-waitlist-every-minute',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://SEU_PROJECT_REF.supabase.co/functions/v1/waitlist-automation',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'super8_service_role_key')
    ),
    body := '{}'::jsonb
  );
  $$
);
```

Confirme que o job está ativo em `cron.job` e acompanhe os resultados em `cron.job_run_details`. Para remover o job: `select cron.unschedule('super8-waitlist-every-minute');`.

## 5. Administrador

O primeiro administrador continua sendo definido pelo campo `profiles.role='admin'`. Use a conta de administrador existente. Não crie um botão público de promoção e nunca compartilhe a service role key.

## 6. Testes obrigatórios antes de produção

Use um torneio de teste e contas de teste para validar:
1. Cadastro e login, incluindo WhatsApp e consentimento.
2. Pix normal, dinheiro, lotação e lista de espera.
3. Vencimento de Pix a cinco minutos do início.
4. Oferta de vaga, SIM, NÃO e ausência de resposta.
5. Recebimento de dinheiro/Pix e bloqueio após 30 minutos do encerramento.
6. Distribuição 8/8/8, sete rodadas e ausência de parceiros repetidos no grupo.
7. Ranking individual, corte dos cinco primeiros e comparação dos três sextos.
8. Quartas, semifinais e final.
9. RLS: participante não pode alterar pagamento, papel de usuário ou placares.
10. Fotos: cada usuário só pode enviar/substituir/excluir a foto dentro da própria pasta; a leitura da foto é pública.
11. Visibilidade pública: participantes autenticados veem apelido, foto, estatísticas e situação da vaga; e-mail/WhatsApp e detalhes financeiros permanecem privados.

Este ZIP é uma atualização de desenvolvimento baseada no schema enviado, não uma implantação já executada na sua conta Supabase/Meta/Vercel. Faça deploy de teste e valide a migração antes de substituir a versão pública.
