import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
Deno.serve(async (req) => {
  const verifyToken = Deno.env.get('WHATSAPP_VERIFY_TOKEN');
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    if (mode === 'subscribe' && token && token === verifyToken) return new Response(challenge || '', { status: 200 });
    return new Response('Forbidden', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  try {
    const appSecret = Deno.env.get('WHATSAPP_APP_SECRET');
    const signature = req.headers.get('x-hub-signature-256');
    if (!appSecret || !signature || !signature.startsWith('sha256=')) return json({ ok: false, error: 'Assinatura do webhook ausente ou não configurada.' }, 401);
    const rawBody = await req.text();
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)));
    const expected = 'sha256=' + Array.from(digest).map(b => b.toString(16).padStart(2, '0')).join('');
    if (expected !== signature) return json({ ok: false, error: 'Assinatura inválida.' }, 401);
    const payload = JSON.parse(rawBody);
    const messages = (payload.entry || []).flatMap((entry: any) => entry.changes || []).flatMap((change: any) => change.value?.messages || []);
    if (!messages.length) return json({ ok: true, ignored: true });
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const outcomes = [];
    for (const message of messages) {
      const phone = String(message.from || '').replace(/\D/g, '');
      const raw = message.button?.text || message.interactive?.button_reply?.title || message.interactive?.button_reply?.id || message.text?.body || '';
      const answer = String(raw).trim().toLocaleLowerCase('pt-BR');
      const accepted = ['sim', 'vou jogar', 'confirmo', 'aceito', 'yes'].includes(answer) || answer.includes('sim, vou jogar');
      const declined = ['não', 'nao', 'não vou jogar', 'nao vou jogar', 'recuso'].includes(answer);
      if (!accepted && !declined) { outcomes.push({ phone, status: 'resposta não reconhecida' }); continue; }
      const { data: profile, error: profileError } = await admin.from('profiles').select('id').eq('whatsapp', phone).maybeSingle();
      if (profileError || !profile) { outcomes.push({ phone, status: 'telefone não encontrado' }); continue; }
      const { data: offer, error: offerError } = await admin.from('registrations').select('id')
        .eq('user_id', profile.id).eq('status', 'offered').gt('response_deadline', new Date().toISOString())
        .order('offered_at', { ascending: false }).limit(1).maybeSingle();
      if (offerError || !offer) { outcomes.push({ phone, status: 'nenhuma convocação válida' }); continue; }
      const { data: result, error: responseError } = await admin.rpc('respond_waitlist_offer', { p_registration_id: offer.id, p_accept: accepted });
      if (!responseError) {
        const accessToken = Deno.env.get('WHATSAPP_ACCESS_TOKEN');
        const phoneId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID');
        const apiVersion = Deno.env.get('WHATSAPP_API_VERSION');
        if (accessToken && phoneId && apiVersion) {
          const reply = accepted
            ? 'Sua vaga no Super 8 está confirmada! O pagamento poderá ser feito até 30 minutos após o encerramento do torneio.'
            : 'Resposta registrada. Obrigado! A próxima pessoa da lista de espera será chamada.';
          await fetch(`https://graph.facebook.com/${apiVersion}/${phoneId}/messages`, {
            method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: reply } })
          });
        }
      }
      outcomes.push({ phone, status: responseError?.message || result });
    }
    return json({ ok: true, outcomes });
  } catch (error) { return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500); }
});
