import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const token = Deno.env.get('WHATSAPP_ACCESS_TOKEN');
    const phoneId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = Deno.env.get('WHATSAPP_API_VERSION');
    const admin = createClient(supabaseUrl, serviceKey);

    const { data: processed, error: processError } = await admin.rpc('process_tournament_automations');
    if (processError) throw processError;

    const { data: offers, error: offersError } = await admin.from('registrations')
      .select('id,whatsapp_sent_at,response_deadline,profiles!inner(nickname,full_name,whatsapp,whatsapp_opt_in),tournaments!inner(name)')
      .eq('status', 'offered').is('whatsapp_sent_at', null).not('response_deadline', 'is', null);
    if (offersError) throw offersError;

    let sent = 0;
    const failures: string[] = [];
    for (const offer of offers || []) {
      const profile = Array.isArray(offer.profiles) ? offer.profiles[0] : offer.profiles;
      const tournament = Array.isArray(offer.tournaments) ? offer.tournaments[0] : offer.tournaments;
      if (!profile?.whatsapp || !profile?.whatsapp_opt_in) {
        failures.push(`${offer.id}: participante sem WhatsApp ou sem consentimento`);
        continue;
      }
      if (!token || !phoneId || !apiVersion) {
        failures.push(`${offer.id}: configure WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID e WHATSAPP_API_VERSION`);
        continue;
      }
      const deadline = new Date(offer.response_deadline).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
      const payload = {
        messaging_product: 'whatsapp',
        to: String(profile.whatsapp).replace(/\D/g, ''),
        type: 'template',
        template: {
          name: Deno.env.get('WHATSAPP_WAITLIST_TEMPLATE') || 'super8_vaga_lista_espera',
          language: { code: 'pt_BR' },
          components: [{ type: 'body', parameters: [
            { type: 'text', text: profile.nickname || profile.full_name || 'Atleta' },
            { type: 'text', text: tournament?.name || 'Super 8' },
            { type: 'text', text: deadline }
          ] }]
        }
      };
      const response = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneId}/messages`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok) { failures.push(`${offer.id}: ${JSON.stringify(result)}`); continue; }
      const { error: updateError } = await admin.from('registrations').update({ whatsapp_sent_at: new Date().toISOString() }).eq('id', offer.id);
      if (updateError) failures.push(`${offer.id}: mensagem enviada, mas não foi possível marcar envio: ${updateError.message}`);
      else sent++;
    }
    return new Response(JSON.stringify({ ok: true, processed, offers_found: offers?.length || 0, sent, failures }), { headers: { ...cors, 'Content-Type': 'application/json' } });
  } catch (error) {
    return new Response(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
  }
});
