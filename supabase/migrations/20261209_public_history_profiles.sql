-- SUPER 8 • HISTÓRICO PÚBLICO, PERFIS PÚBLICOS E FOTOS
-- Migração incremental: não remove nem recria inscrições, resultados ou contas.
-- Aplicar somente depois de fazer backup do banco atual.

begin;

-- Foto do jogador. O endereço é público, mas os dados de contato continuam privados.
alter table public.profiles
  add column if not exists nickname text,
  add column if not exists avatar_url text;

update public.profiles
set nickname = coalesce(nullif(nickname, ''), nullif(full_name, ''))
where nickname is null or nickname = '';

alter table public.registrations
  add column if not exists group_code text;

grant update (avatar_url) on public.profiles to authenticated;

-- View pública de inscrições: mostra somente identidade pública e situação da vaga.
-- Mantém payment_status/payment_method e os demais dados protegidos na tabela original.
create or replace view public.public_tournament_registrations
with (security_barrier = true)
as
select id, tournament_id, user_id, status, group_code, created_at
from public.registrations;

grant select on public.public_tournament_registrations to authenticated;

-- View pública limitada: não expõe e-mail, WhatsApp, cargo ou bloqueio financeiro.
-- As views são executadas com os privilégios do proprietário, permitindo mostrar
-- somente estas colunas sem abrir a tabela profiles inteira.
create or replace view public.public_player_profiles
with (security_barrier = true)
as
select
  id,
  coalesce(nullif(nickname, ''), nullif(full_name, ''), 'Atleta') as nickname,
  full_name,
  avatar_url
from public.profiles;

grant select on public.public_player_profiles to authenticated;

-- Bucket público somente para servir as fotos. O upload/substituição/exclusão
-- continua restrito à pasta UUID do próprio usuário.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'player-avatars',
  'player-avatars',
  true,
  3145728,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = true,
    file_size_limit = 3145728,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "Players upload own avatar" on storage.objects;
drop policy if exists "Players update own avatar" on storage.objects;
drop policy if exists "Players delete own avatar" on storage.objects;

create policy "Players upload own avatar"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'player-avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Players update own avatar"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'player-avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'player-avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Players delete own avatar"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'player-avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

commit;

-- Depois da execução, o PostgREST normalmente atualiza o schema cache automaticamente.
notify pgrst, 'reload schema';
