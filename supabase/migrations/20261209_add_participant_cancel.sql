-- SUPER 8 • Cancelamento da própria inscrição pelo participante
-- Execute no SQL Editor do Supabase depois de fazer backup.
-- A função não permite cancelar inscrições de outros usuários nem alterar pagamentos.

create or replace function public.cancel_my_tournament_registration(p_registration_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.registrations%rowtype;
  t public.tournaments%rowtype;
  starts_at timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Faça login para cancelar sua inscrição.';
  end if;

  select * into r
  from public.registrations
  where id = p_registration_id
    and user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Inscrição não encontrada para sua conta.';
  end if;

  if r.status = 'cancelled' then
    return 'already_cancelled';
  end if;

  select * into t
  from public.tournaments
  where id = r.tournament_id
  for update;

  if not found or t.status <> 'open' then
    raise exception 'Este torneio não está mais aceitando cancelamentos.';
  end if;

  starts_at := (t.event_date + t.start_time) at time zone 'America/Sao_Paulo';
  if now() >= starts_at then
    raise exception 'O cancelamento pelo participante só pode ser feito antes do início do torneio.';
  end if;

  if r.status not in ('pending','confirmed','waitlist','offered') then
    raise exception 'Esta inscrição não pode mais ser cancelada.';
  end if;

  update public.registrations
  set status = 'cancelled',
      response_deadline = null
  where id = r.id;

  -- A função existente respeita a regra de convocação: só oferece vaga
  -- quando atingir o marco de 10 minutos antes do início.
  perform public.promote_next_waitlist(r.tournament_id);

  return 'cancelled';
end;
$$;

revoke all on function public.cancel_my_tournament_registration(uuid) from public, anon;
grant execute on function public.cancel_my_tournament_registration(uuid) to authenticated;
