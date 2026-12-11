-- Super 8: corrigir RLS do upload de fotos de perfil
-- Execute no SQL Editor do Supabase.
--
-- O frontend envia para o bucket player-avatars no caminho:
--   <auth.uid()>/avatar.webp
-- A política permite que cada usuário gerencie somente arquivos dentro
-- da própria pasta. Não desative RLS e não use a chave service_role no navegador.

-- Garante que o bucket exista, seja público para exibir as fotos via getPublicUrl,
-- e respeite o limite de 5 MB usado pelo frontend após compressão.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'player-avatars',
  'player-avatars',
  true,
  5242880,
  array['image/webp']
)
on conflict (id) do update
set public = true,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/webp'];

-- Cada usuário pode consultar os objetos da própria pasta (necessário para upsert).
drop policy if exists "player_avatars_select_own" on storage.objects;
create policy "player_avatars_select_own"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'player-avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
);

-- Primeiro envio da foto.
drop policy if exists "player_avatars_insert_own" on storage.objects;
create policy "player_avatars_insert_own"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'player-avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
);

-- Substituição da foto existente (o frontend usa upsert: true).
drop policy if exists "player_avatars_update_own" on storage.objects;
create policy "player_avatars_update_own"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'player-avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
)
with check (
  bucket_id = 'player-avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
);
