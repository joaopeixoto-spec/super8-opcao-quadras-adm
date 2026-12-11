-- Super 8: árbitros assistentes temporários por torneio
-- Execute no SQL Editor do projeto Supabase antes de publicar a versão atualizada.

create table if not exists public.tournament_officials (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'assistant_referee'
    check (role in ('assistant_referee')),
  granted_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (tournament_id, user_id)
);

alter table public.tournament_officials enable row level security;

grant select, insert, delete on public.tournament_officials to authenticated;

drop policy if exists "officials_select_self_or_admin" on public.tournament_officials;
create policy "officials_select_self_or_admin"
on public.tournament_officials for select to authenticated
using (
  user_id = auth.uid()
  or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  )
);

drop policy if exists "officials_admin_insert" on public.tournament_officials;
create policy "officials_admin_insert"
on public.tournament_officials for insert to authenticated
with check (
  exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  )
  and granted_by = auth.uid()
);

drop policy if exists "officials_admin_delete" on public.tournament_officials;
create policy "officials_admin_delete"
on public.tournament_officials for delete to authenticated
using (
  exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  )
);

-- A política é aditiva às políticas existentes: o administrador continua com
-- seus acessos, e o assistente só pode atualizar placares do torneio designado.
drop policy if exists "assistant_referee_update_match_scores" on public.matches;
create policy "assistant_referee_update_match_scores"
on public.matches for update to authenticated
using (
  exists (
    select 1 from public.tournament_officials o
    where o.tournament_id = matches.tournament_id
      and o.user_id = auth.uid()
      and o.role = 'assistant_referee'
  )
)
with check (
  exists (
    select 1 from public.tournament_officials o
    where o.tournament_id = matches.tournament_id
      and o.user_id = auth.uid()
      and o.role = 'assistant_referee'
  )
);


-- Impede que o assistente altere equipes, fase, grupo, torneio ou outros dados
-- da partida. Para ele, somente os quatro campos de placar podem mudar.
create or replace function public.limit_assistant_referee_match_updates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.tournament_officials o
    where o.tournament_id = old.tournament_id
      and o.user_id = auth.uid()
      and o.role = 'assistant_referee'
  ) and not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  ) then
    if (to_jsonb(new) - array['score_a','score_b','winner','played'])
      is distinct from
       (to_jsonb(old) - array['score_a','score_b','winner','played'])
    then
      raise exception 'Árbitro assistente só pode alterar os placares da partida.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists limit_assistant_referee_match_updates on public.matches;
create trigger limit_assistant_referee_match_updates
before update on public.matches
for each row execute function public.limit_assistant_referee_match_updates();
