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

-- Ranking totalmente editável pelo administrador, por torneio.
-- Os ajustes substituem os números calculados automaticamente e são públicos
-- para usuários autenticados, preservando o acesso de leitura à classificação.
create table if not exists public.tournament_standings_overrides (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  group_code text not null check (group_code in ('A','B','C')),
  wins integer not null default 0 check (wins >= 0),
  saldo integer not null default 0,
  games_for integer not null default 0 check (games_for >= 0),
  games_against integer not null default 0 check (games_against >= 0),
  manual_position integer check (manual_position between 1 and 24),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  unique (tournament_id, user_id)
);

alter table public.tournament_standings_overrides enable row level security;
grant select, insert, update on public.tournament_standings_overrides to authenticated;

drop policy if exists "standings_overrides_read_authenticated" on public.tournament_standings_overrides;
create policy "standings_overrides_read_authenticated"
on public.tournament_standings_overrides for select to authenticated
using (true);

drop policy if exists "standings_overrides_admin_insert" on public.tournament_standings_overrides;
create policy "standings_overrides_admin_insert"
on public.tournament_standings_overrides for insert to authenticated
with check (
  updated_by = auth.uid()
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
);

drop policy if exists "standings_overrides_admin_update" on public.tournament_standings_overrides;
create policy "standings_overrides_admin_update"
on public.tournament_standings_overrides for update to authenticated
using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'))
with check (
  updated_by = auth.uid()
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
);

-- Ranking anual: ajustes manuais por ano, visíveis para todos os usuários autenticados.
create table if not exists public.annual_ranking_overrides (
  year integer primary key,
  rows jsonb not null default '[]'::jsonb,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);
alter table public.annual_ranking_overrides enable row level security;
drop policy if exists "annual ranking readable by authenticated" on public.annual_ranking_overrides;
create policy "annual ranking readable by authenticated"
  on public.annual_ranking_overrides for select to authenticated using (true);
drop policy if exists "admins manage annual ranking" on public.annual_ranking_overrides;
create policy "admins manage annual ranking"
  on public.annual_ranking_overrides for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'));
