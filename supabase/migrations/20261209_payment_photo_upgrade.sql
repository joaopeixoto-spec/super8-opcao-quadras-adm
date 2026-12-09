-- SUPER 8: AJUSTE DE FOTOS E DADOS DO RECEBEDOR PIX
-- Faça backup antes de executar. Migração incremental: não altera inscrições ou pagamentos.
begin;

-- Fotos originais de até 25 MB são reduzidas no navegador para WebP até 5 MB.
update storage.buckets
set file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'player-avatars';

-- Dados exigidos para montar o QR Code Pix EMV válido.
alter table public.tournaments
  add column if not exists pix_merchant_name text,
  add column if not exists pix_merchant_city text;

commit;

notify pgrst, 'reload schema';
