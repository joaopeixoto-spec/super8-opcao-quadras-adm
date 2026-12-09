-- SUPER 8 • OPÇÃO QUADRAS
-- Migração incremental para o schema entregue no ZIP original.
-- Faça backup antes de executar. NÃO execute schema.sql novamente em um banco já existente.

begin;

-- 1) Perfil: apelido, WhatsApp e bloqueio financeiro.
alter table public.profiles
  add column if not exists nickname text,
  add column if not exists email text,
  add column if not exists whatsapp text,
  add column if not exists whatsapp_opt_in boolean not null default false,
  add column if not exists payment_blocked boolean not null default false;

update public.profiles
set nickname = coalesce(nullif(nickname, ''), nullif(full_name, '')),
    email = coalesce(email, (select u.email from auth.users u where u.id = profiles.id))
where nickname is null or nickname = '' or email is null;

create or replace function public.new_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles(id, full_name, nickname, email, whatsapp, whatsapp_opt_in)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'nickname', ''),
    coalesce(new.raw_user_meta_data->>'nickname', new.raw_user_meta_data->>'full_name', ''),
    new.email,
    nullif(new.raw_user_meta_data->>'whatsapp', ''),
    coalesce((new.raw_user_meta_data->>'whatsapp_opt_in')::boolean, false)
  )
  on conflict (id) do update set
    full_name = excluded.full_name,
    nickname = excluded.nickname,
    email = excluded.email,
    whatsapp = excluded.whatsapp,
    whatsapp_opt_in = excluded.whatsapp_opt_in;
  return new;
end;
$$;

-- 2) Torneio: momento de encerramento para calcular o prazo de 30 minutos.
alter table public.tournaments add column if not exists ended_at timestamptz;

-- 3) Inscrições: forma de pagamento, grupo e controle da lista de espera.
alter table public.registrations
  add column if not exists payment_method text not null default 'pix',
  add column if not exists payment_deadline timestamptz,
  add column if not exists group_code text,
  add column if not exists offered_at timestamptz,
  add column if not exists response_deadline timestamptz,
  add column if not exists waitlist_confirmed_at timestamptz,
  add column if not exists whatsapp_sent_at timestamptz;

alter table public.registrations drop constraint if exists registrations_status_check;
alter table public.registrations drop constraint if exists registrations_payment_status_check;
alter table public.registrations drop constraint if exists registrations_payment_method_check;
alter table public.registrations
  add constraint registrations_status_check
  check (status in ('pending','confirmed','waitlist','offered','cancelled'));
alter table public.registrations
  add constraint registrations_payment_status_check
  check (payment_status in ('pending','paid','overdue'));
alter table public.registrations
  add constraint registrations_payment_method_check
  check (payment_method in ('pix','cash','waitlist'));
alter table public.registrations
  add constraint registrations_group_code_check
  check (group_code is null or group_code in ('A','B','C'));

-- Registros antigos mantêm seus estados; quem já está pago continua pago.
update public.registrations set payment_method = 'pix' where payment_method is null;

-- Define o vencimento dos Pix pendentes que já existiam antes desta atualização.
update public.registrations r
set payment_deadline = ((t.event_date + t.start_time) at time zone 'America/Sao_Paulo') - interval '5 minutes'
from public.tournaments t
where r.tournament_id = t.id and r.status = 'pending'
  and r.payment_method = 'pix' and r.payment_status = 'pending'
  and r.payment_deadline is null;

-- 4) Partidas: suporte à identificação individual dos atletas e geração de fases.
alter table public.matches
  add column if not exists phase text not null default 'manual',
  add column if not exists group_code text,
  add column if not exists round_no integer,
  add column if not exists team_a_user_ids uuid[] not null default '{}',
  add column if not exists team_b_user_ids uuid[] not null default '{}',
  add column if not exists played boolean not null default true;

alter table public.matches drop constraint if exists matches_phase_check;
alter table public.matches
  add constraint matches_phase_check
  check (phase in ('manual','group','quarterfinal','semifinal','final'));

drop policy if exists "profiles read authenticated" on public.profiles;
create policy "profiles read self or admin" on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());

-- Impede que o próprio participante altere role ou bloqueio financeiro.
revoke update on public.profiles from authenticated;
grant update (full_name, nickname, whatsapp, whatsapp_opt_in) on public.profiles to authenticated;

create index if not exists registrations_tournament_status_created_idx
  on public.registrations(tournament_id, status, created_at);
create index if not exists matches_tournament_phase_idx
  on public.matches(tournament_id, phase, group_code, round_no);

-- 5) RPC de inscrição: Pix vence 5 min antes; dinheiro reserva vaga imediatamente.
create or replace function public.register_for_tournament_v2(
  p_tournament_id uuid,
  p_payment_method text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.tournaments%rowtype;
  active_count integer;
  blocked boolean;
  starts_at timestamptz;
begin
  if auth.uid() is null then raise exception 'Faça login para se inscrever.'; end if;
  if p_payment_method not in ('pix','cash') then raise exception 'Forma de pagamento inválida.'; end if;

  select coalesce(payment_blocked, false) into blocked
  from public.profiles where id = auth.uid();
  if coalesce(blocked, false) then raise exception 'Existe uma pendência financeira. Regularize antes de se inscrever.'; end if;

  select * into t from public.tournaments
  where id = p_tournament_id and status = 'open' for update;
  if not found then raise exception 'Torneio não encontrado ou inscrições encerradas.'; end if;

  if exists(select 1 from public.registrations where tournament_id = p_tournament_id and user_id = auth.uid() and status <> 'cancelled') then
    raise exception 'Você já possui inscrição neste torneio.';
  end if;

  starts_at := (t.event_date + t.start_time) at time zone 'America/Sao_Paulo';
  if p_payment_method = 'pix' and now() >= starts_at - interval '5 minutes' then
    raise exception 'O prazo para reservar por Pix terminou. Consulte o administrador sobre disponibilidade.';
  end if;
  select count(*) into active_count from public.registrations
  where tournament_id = p_tournament_id and status in ('pending','confirmed','offered');

  if active_count < t.capacity then
    if p_payment_method = 'cash' then
      insert into public.registrations(tournament_id,user_id,status,payment_method,payment_status)
      values(p_tournament_id,auth.uid(),'confirmed','cash','pending');
    else
      insert into public.registrations(tournament_id,user_id,status,payment_method,payment_status,payment_deadline)
      values(p_tournament_id,auth.uid(),'pending','pix','pending',starts_at - interval '5 minutes');
    end if;
    return 'confirmed';
  else
    insert into public.registrations(tournament_id,user_id,status,payment_method,payment_status)
    values(p_tournament_id,auth.uid(),'waitlist',p_payment_method,'pending');
    return 'waitlist';
  end if;
end;
$$;
revoke all on function public.register_for_tournament_v2(uuid,text) from public;
grant execute on function public.register_for_tournament_v2(uuid,text) to authenticated;

-- 6) Oferta de vaga: só chama a fila quando faltarem 10 minutos ou menos.
create or replace function public.promote_next_waitlist(p_tournament_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.tournaments%rowtype;
  next_reg public.registrations%rowtype;
  active_count integer;
  starts_at timestamptz;
  deadline timestamptz;
begin
  select * into t from public.tournaments where id = p_tournament_id for update;
  if not found or t.status <> 'open' then return null; end if;
  starts_at := (t.event_date + t.start_time) at time zone 'America/Sao_Paulo';
  if now() < starts_at - interval '10 minutes' then return null; end if;

  select count(*) into active_count from public.registrations
  where tournament_id = p_tournament_id and status in ('pending','confirmed','offered');
  if active_count >= t.capacity then return null; end if;

  select r.* into next_reg from public.registrations r
  join public.profiles p on p.id = r.user_id
  where r.tournament_id = p_tournament_id and r.status = 'waitlist'
    and coalesce(p.payment_blocked, false) = false
  order by r.created_at asc, r.id asc
  for update of r skip locked limit 1;
  if not found then return null; end if;

  if now() < starts_at then deadline := starts_at + interval '10 minutes';
  else deadline := now() + interval '10 minutes'; end if;

  update public.registrations
  set status = 'offered', offered_at = now(), response_deadline = deadline, whatsapp_sent_at = null
  where id = next_reg.id;
  return next_reg.id;
end;
$$;

-- 7) Resposta à convocação (também usada pelo webhook do WhatsApp).
create or replace function public.respond_waitlist_offer(p_registration_id uuid, p_accept boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare r public.registrations%rowtype;
begin
  select * into r from public.registrations where id = p_registration_id for update;
  if not found then raise exception 'Convocação não encontrada.'; end if;
  if r.status <> 'offered' then raise exception 'Esta convocação não está mais disponível.'; end if;
  if coalesce(auth.role(), '') <> 'service_role' and auth.uid() is distinct from r.user_id and not public.is_admin() then raise exception 'Esta convocação pertence a outro participante.'; end if;
  if r.response_deadline is not null and now() > r.response_deadline then raise exception 'O prazo da convocação terminou.'; end if;

  if p_accept then
    update public.registrations
    set status = 'confirmed', payment_method = 'waitlist', payment_status = 'pending',
        payment_deadline = null, waitlist_confirmed_at = now(), response_deadline = null
    where id = p_registration_id;
    return 'confirmed';
  else
    update public.registrations set status = 'cancelled', response_deadline = null where id = p_registration_id;
    perform public.promote_next_waitlist(r.tournament_id);
    return 'declined';
  end if;
end;
$$;
revoke all on function public.respond_waitlist_offer(uuid,boolean) from public;
revoke all on function public.promote_next_waitlist(uuid) from public, anon, authenticated;
grant execute on function public.respond_waitlist_offer(uuid,boolean) to authenticated, service_role;

-- 8) Confirmação administrativa de pagamento.
create or replace function public.admin_set_registration_paid(p_registration_id uuid, p_paid boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare target_user uuid;
begin
  if not public.is_admin() then raise exception 'Apenas administradores podem alterar pagamentos.'; end if;
  update public.registrations
  set payment_status = case when p_paid then 'paid' else 'pending' end,
      status = case
        when p_paid and status = 'pending' then 'confirmed'
        when not p_paid and payment_method = 'pix' and status = 'confirmed' then 'pending'
        else status
      end
  where id = p_registration_id
  returning user_id into target_user;
  if target_user is null then raise exception 'Inscrição não encontrada.'; end if;
  update public.profiles p set payment_blocked = exists (
    select 1 from public.registrations r where r.user_id = target_user and r.payment_status = 'overdue'
  ) where p.id = target_user;
end;
$$;
revoke all on function public.admin_set_registration_paid(uuid,boolean) from public;
grant execute on function public.admin_set_registration_paid(uuid,boolean) to authenticated;

-- 9) Rotina chamada por agendamento (Edge Function/pg_cron) a cada minuto.
create or replace function public.process_tournament_automations()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare t record; changed integer := 0; affected integer;
begin
  -- Pix não pago: cancela a reserva ao atingir o prazo de 5 min antes do início.
  update public.registrations r
  set status = 'cancelled'
  from public.tournaments t
  where r.tournament_id = t.id
    and r.status = 'pending'
    and r.payment_method = 'pix'
    and r.payment_status = 'pending'
    and r.payment_deadline is not null
    and r.payment_deadline <= now();
  get diagnostics affected = row_count; changed := changed + affected;

  -- Convocação sem resposta: encerra a oferta e libera a próxima pessoa.
  update public.registrations
  set status = 'waitlist', response_deadline = null, whatsapp_sent_at = null
  where status = 'offered' and response_deadline is not null and response_deadline <= now();
  get diagnostics affected = row_count; changed := changed + affected;

  -- Dívidas de dinheiro/convocação: 30 minutos após o encerramento marcado pelo admin.
  for t in
    select distinct r.user_id, r.tournament_id
    from public.registrations r join public.tournaments e on e.id = r.tournament_id
    where e.ended_at is not null and e.ended_at + interval '30 minutes' <= now()
      and r.status = 'confirmed' and r.payment_status = 'pending'
      and r.payment_method in ('cash','waitlist')
  loop
    update public.registrations set payment_status = 'overdue'
    where tournament_id = t.tournament_id and user_id = t.user_id
      and status = 'confirmed' and payment_status = 'pending';
    update public.profiles set payment_blocked = true where id = t.user_id;
    changed := changed + 1;
  end loop;

  -- Preenche vagas livres na ordem da lista, respeitando o marco de 10 min.
  for t in select id from public.tournaments where status = 'open' loop
    perform public.promote_next_waitlist(t.id);
  end loop;
  return changed;
end;
$$;
revoke all on function public.process_tournament_automations() from public;
grant execute on function public.process_tournament_automations() to service_role;

commit;

-- ATENÇÃO: a função de automação precisa ser chamada por agendamento a cada minuto.
-- Veja README.md. Não configure credenciais service_role no frontend.
