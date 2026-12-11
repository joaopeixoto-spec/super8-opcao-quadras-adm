import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import QRCode from 'qrcode';
import './style.css';
import { liveEvents, computeChampions, resolveKey, availableQuarters, buildQuarter, buildGeneral, quarterLabel, POINTS } from './ranking.js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey) : null;
const money = value => Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dateTime = (date, time) => new Date(`${date}T${time || '00:00'}:00`);
const shuffle = items => [...items].sort(() => Math.random() - 0.5);

function App() {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [authMode, setAuthMode] = useState('login');
  const [tab, setTab] = useState('event');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState([]);
  const [event, setEvent] = useState(null);
  const [registrations, setRegistrations] = useState([]);
  const [matches, setMatches] = useState([]);
  const [paymentMethod, setPaymentMethod] = useState('pix');
  const [selectedMatch, setSelectedMatch] = useState('');
  const [scoreA, setScoreA] = useState('4');
  const [scoreB, setScoreB] = useState('2');
  const [community, setCommunity] = useState({ tournaments: [], registrations: [], matches: [], players: [] });
  const [selectedPublicPlayer, setSelectedPublicPlayer] = useState(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [officials, setOfficials] = useState([]);
  const [selectedOfficial, setSelectedOfficial] = useState('');
  const [standingsOverrides, setStandingsOverrides] = useState([]);
  const [annualRankingOverrides, setAnnualRankingOverrides] = useState({});

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setProfile(null);
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => { if (session) loadProfile(); }, [session]);
  useEffect(() => { if (supabase && session) { loadEvents(); loadCommunityData(); } }, [session]);
  useEffect(() => { if (event && session) refreshEvent(); }, [event, session, profile?.role]);

  async function loadProfile() {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (error) setMessage(error.message); else setProfile(data);
  }

  async function loadEvents() {
    const { data, error } = await supabase.from('tournaments').select('*').order('created_at', { ascending: false });
    if (error) { setMessage(error.message); return; }
    setEvents(data || []);
    if (data?.length) setEvent(current => current || data[0]);
  }

  async function loadCommunityData() {
    const [tournamentsRes, registrationsRes, matchesRes, playersRes] = await Promise.all([
      supabase.from('tournaments').select('*').order('event_date', { ascending: false }),
      supabase.from('public_tournament_registrations').select('id,tournament_id,user_id,status,group_code,created_at'),
      supabase.from('matches').select('*').eq('played', true).order('created_at', { ascending: false }),
      supabase.from('public_player_profiles').select('id,nickname,full_name,avatar_url')
    ]);
    const firstError = tournamentsRes.error || registrationsRes.error || matchesRes.error || playersRes.error;
    if (firstError) { setMessage(`Não foi possível carregar o histórico público: ${firstError.message}`); return; }
    setCommunity({
      tournaments: tournamentsRes.data || [],
      registrations: registrationsRes.data || [],
      matches: matchesRes.data || [],
      players: playersRes.data || []
    });
    const { data: annualRows, error: annualError } = await supabase.from('annual_ranking_overrides').select('year,rows');
    if (!annualError) setAnnualRankingOverrides(Object.fromEntries((annualRows || []).map(row => [row.year, row.rows || []])));
    else if (!annualError.message.toLowerCase().includes('annual_ranking_overrides')) setMessage(`Não foi possível carregar os ajustes do ranking anual: ${annualError.message}`);
  }

  async function refreshEvent() {
    const { data: regs, error: regsError } = await supabase.from('public_tournament_registrations')
      .select('*')
      .eq('tournament_id', event.id).order('created_at', { ascending: true });
    if (regsError) {
      setMessage(`Não foi possível carregar inscrições: ${regsError.message}`);
      return;
    }
    const userIds = [...new Set((regs || []).map(r => r.user_id))];
    let publicProfiles = [];
    if (userIds.length) {
      const { data, error } = await supabase.from('public_player_profiles')
        .select('id,nickname,full_name,avatar_url').in('id', userIds);
      if (error) setMessage(`Não foi possível carregar os perfis públicos: ${error.message}`);
      publicProfiles = data || [];
    }
    let privateRegistrations = [];
    if (profile?.role === 'admin') {
      const { data } = await supabase.from('registrations').select('*').eq('tournament_id', event.id);
      privateRegistrations = data || [];
    } else {
      const { data } = await supabase.from('registrations').select('*')
        .eq('tournament_id', event.id).eq('user_id', session.user.id);
      privateRegistrations = data || [];
    }
    let privateProfiles = [];
    if (profile?.role === 'admin' && userIds.length) {
      const { data } = await supabase.from('profiles')
        .select('id,email,whatsapp,payment_blocked').in('id', userIds);
      privateProfiles = data || [];
    }
    const publicById = new Map(publicProfiles.map(p => [p.id, p]));
    const privateById = new Map(privateProfiles.map(p => [p.id, p]));
    const privateRegsById = new Map(privateRegistrations.map(r => [r.id, r]));
    setRegistrations((regs || []).map(r => {
      const privateReg = privateRegsById.get(r.id) || {};
      const ownPrivateProfile = r.user_id === session.user.id ? profile || {} : {};
      return {
        ...r,
        ...privateReg,
        profiles: {
          ...(publicById.get(r.user_id) || {}),
          ...ownPrivateProfile,
          ...(privateById.get(r.user_id) || {})
        }
      };
    }));
    const { data: games, error: matchesError } = await supabase.from('matches')
      .select('*').eq('tournament_id', event.id).order('phase').order('group_code').order('round_no').order('match_no');
    if (!matchesError) setMatches(games || []);
    const { data: manualRows, error: manualError } = await supabase.from('tournament_standings_overrides').select('*').eq('tournament_id', event.id);
    if (!manualError) setStandingsOverrides(manualRows || []);
    else setMessage(`Não foi possível carregar os ajustes manuais do ranking: ${manualError.message}`);
    const { data: assignedOfficials, error: officialsError } = await supabase
      .from('tournament_officials').select('id,tournament_id,user_id,role')
      .eq('tournament_id', event.id);
    if (!officialsError) setOfficials(assignedOfficials || []);
    else { setOfficials([]); if (!officialsError.message.includes('tournament_officials')) setMessage(officialsError.message); }
    loadCommunityData();
  }

  async function uploadAvatar(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setMessage('Escolha uma imagem JPG, PNG ou WEBP.'); e.target.value = ''; return;
    }
    // Aceita fotos originais grandes de celulares e reduz a imagem antes do upload.
    if (file.size > 25 * 1024 * 1024) {
      setMessage('A foto original pode ter até 25 MB. Escolha uma imagem menor.'); e.target.value = ''; return;
    }
    setAvatarBusy(true);
    try {
      const bitmap = await createImageBitmap(file);
      const maxSide = 2048;
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      const toBlob = quality => new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      let compressed = await toBlob(0.88);
      if (!compressed) throw new Error('Não foi possível processar a imagem neste navegador.');
      if (compressed.size > 5 * 1024 * 1024) compressed = await toBlob(0.78);
      if (!compressed || compressed.size > 5 * 1024 * 1024) {
        throw new Error('A foto ainda ficou muito grande após a compressão. Escolha outra imagem.');
      }
      const path = `${session.user.id}/avatar.webp`;
      const { error: uploadError } = await supabase.storage.from('player-avatars')
        .upload(path, compressed, { upsert: true, contentType: 'image/webp', cacheControl: '3600' });
      if (uploadError) throw uploadError;
      const { data: urlData } = supabase.storage.from('player-avatars').getPublicUrl(path);
      const avatarUrl = `${urlData.publicUrl}?v=${Date.now()}`;
      const { data, error } = await supabase.from('profiles')
        .update({ avatar_url: avatarUrl }).eq('id', session.user.id)
        .select('*').single();
      if (error) throw error;
      setProfile(data);
      setMessage('Foto de perfil atualizada com boa qualidade.');
      loadCommunityData(); refreshEvent();
    } catch (error) {
      setMessage(`Não foi possível enviar a foto: ${error.message}`);
    } finally {
      setAvatarBusy(false);
      e.target.value = '';
    }
  }

  async function saveAnnualRanking(year, rows) {
    if (profile?.role !== 'admin') return;
    const { error } = await supabase.from('annual_ranking_overrides').upsert({ year: Number(year), rows, updated_by: session.user.id }, { onConflict: 'year' });
    if (error) { setMessage(`Não foi possível salvar o ranking anual: ${error.message}`); return; }
    setAnnualRankingOverrides(current => ({ ...current, [year]: rows }));
    setMessage(`Ranking anual de ${year} atualizado para todos os usuários.`);
  }

  async function changePassword(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get('new_password') || '');
    const confirmation = String(form.get('confirm_password') || '');
    if (password.length < 8) { setMessage('A nova senha deve ter pelo menos 8 caracteres.'); return; }
    if (password !== confirmation) { setMessage('As senhas não coincidem.'); return; }
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    setMessage(error?.message || 'Senha alterada com sucesso.');
    if (!error) e.currentTarget.reset();
  }

  async function handleAuth(e) {
    e.preventDefault(); setBusy(true); setMessage('');
    const form = new FormData(e.currentTarget);
    const email = String(form.get('email')).trim();
    const password = String(form.get('password'));
    let result;
    if (authMode === 'signup') {
      const nickname = String(form.get('nickname')).trim();
      const whatsapp = String(form.get('whatsapp')).replace(/\D/g, '');
      if (whatsapp.length < 10 || whatsapp.length > 13) {
        setBusy(false); setMessage('Informe um WhatsApp válido com DDD e código do país.'); return;
      }
      result = await supabase.auth.signUp({ email, password, options: { data: { nickname, full_name: nickname, whatsapp, whatsapp_opt_in: form.get('whatsapp_consent') === 'on' } } });
    } else result = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    setMessage(result.error?.message || (authMode === 'signup' ? 'Cadastro enviado. Verifique seu e-mail para confirmar a conta.' : 'Login realizado.'));
    if (!result.error && authMode === 'signup') e.currentTarget.reset();
  }

  async function signOut() { await supabase.auth.signOut(); setProfile(null); setTab('event'); }

  async function saveProfile(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const nickname = String(form.get('nickname') || '').trim();
    const whatsapp = String(form.get('whatsapp') || '').replace(/\D/g, '');
    if (!nickname) { setMessage('Informe seu primeiro nome ou apelido.'); return; }
    if (whatsapp.length < 10 || whatsapp.length > 13) { setMessage('Informe um WhatsApp válido com DDD e código do país.'); return; }
    setBusy(true);
    const { data, error } = await supabase.from('profiles')
      .update({ nickname, full_name: nickname, whatsapp })
      .eq('id', session.user.id)
      .select('*')
      .single();
    setBusy(false);
    if (error) setMessage(`Não foi possível salvar o perfil: ${error.message}`);
    else { setProfile(data); setMessage('Perfil atualizado com sucesso.'); }
  }

  async function cancelOwnRegistration(registration) {
    if (!window.confirm('Deseja realmente cancelar sua inscrição? A vaga poderá ser oferecida à lista de espera.')) return;
    setBusy(true);
    const { data, error } = await supabase.rpc('cancel_my_tournament_registration', { p_registration_id: registration.id });
    setBusy(false);
    setMessage(error?.message || (data === 'cancelled' ? 'Inscrição cancelada. A vaga será oferecida conforme as regras da lista de espera.' : 'Solicitação de cancelamento processada.'));
    await refreshEvent();
  }

  async function enroll(method = paymentMethod) {
    if (!event) return;
    setPaymentMethod(method);
    setBusy(true);
    const { data, error } = await supabase.rpc('register_for_tournament_v2', {
      p_tournament_id: event.id, p_payment_method: method
    });
    setBusy(false);
    setShowPaymentModal(false);
    setMessage(error?.message || (data === 'waitlist' ? 'Torneio lotado. Você entrou na lista de espera.' : method === 'cash' ? 'Vaga reservada! Faça o pagamento diretamente no caixa da Opção Quadras até 30 minutos após o encerramento.' : 'Inscrição registrada. Faça o Pix pelo QR Code ou código copia e cola abaixo.'));
    await refreshEvent();
  }

  async function savePixDetails(e) {
    e.preventDefault();
    if (!event) return;
    const form = new FormData(e.currentTarget);
    const pix_merchant_name = String(form.get('pix_merchant_name') || '').trim();
    const pix_merchant_city = String(form.get('pix_merchant_city') || '').trim();
    setBusy(true);
    const { data, error } = await supabase.from('tournaments')
      .update({ pix_merchant_name, pix_merchant_city })
      .eq('id', event.id).select().single();
    setBusy(false);
    if (error) setMessage(`Não foi possível salvar os dados Pix: ${error.message}`);
    else { setEvent(data); setMessage('Dados do recebedor Pix atualizados.'); }
  }

  async function createTournament(e) {
    e.preventDefault(); const form = new FormData(e.currentTarget);
    setBusy(true);
    const { data, error } = await supabase.from('tournaments').insert({
      name: form.get('name'), event_date: form.get('date'), start_time: form.get('time'),
      capacity: 24, entry_fee: Number(form.get('fee') || 40), pix_key: form.get('pix') || '', pix_merchant_name: form.get('pix_merchant_name') || '', pix_merchant_city: form.get('pix_merchant_city') || '', status: 'open'
    }).select().single();
    setBusy(false); setMessage(error?.message || 'Torneio criado.');
    if (data) { await loadEvents(); setEvent(data); e.currentTarget.reset(); }
  }

  async function updatePayment(registration, paid) {
    const { error } = await supabase.rpc('admin_set_registration_paid', { p_registration_id: registration.id, p_paid: paid });
    setMessage(error?.message || (paid ? 'Pagamento confirmado e pendência atualizada.' : 'Pagamento marcado como pendente.'));
    refreshEvent();
  }

  async function cancelRegistration(registration) {
    if (!window.confirm('Cancelar esta inscrição e liberar a vaga?')) return;
    const { error } = await supabase.from('registrations').update({ status: 'cancelled' }).eq('id', registration.id);
    setMessage(error?.message || 'Inscrição cancelada. A automação oferecerá a vaga à lista de espera.'); refreshEvent();
  }

  async function respondOffer(registration, accepted) {
    const { error } = await supabase.rpc('respond_waitlist_offer', { p_registration_id: registration.id, p_accept: accepted });
    setMessage(error?.message || (accepted ? 'Vaga confirmada. O pagamento poderá ser feito até 30 minutos após o encerramento.' : 'Você recusou a vaga. A próxima pessoa será chamada.'));
    refreshEvent();
  }

  function makeGroupSchedule(players, groupCode) {
    const rotation = [...players];
    const result = [];
    for (let round = 1; round <= 7; round++) {
      const pairs = [];
      for (let i = 0; i < 4; i++) pairs.push([rotation[i], rotation[7 - i]]);
      const ordered = shuffle(pairs);
      for (let i = 0; i < 2; i++) result.push({ groupCode, round, matchNo: (round - 1) * 2 + i + 1, teamA: ordered[i * 2], teamB: ordered[i * 2 + 1] });
      const last = rotation.pop(); rotation.splice(1, 0, last);
    }
    return result;
  }

  async function generateGroups() {
    if (event.capacity !== 24) { setMessage('Este torneio foi criado com capacidade diferente de 24. O formato de grupos exige exatamente 24 vagas.'); return; }
    const eligible = registrations.filter(r => ['confirmed'].includes(r.status) && !r.profiles?.payment_blocked);
    if (eligible.length !== 24) { setMessage(`É necessário ter exatamente 24 participantes com vaga confirmada e sem bloqueio. Encontrados: ${eligible.length}.`); return; }
    if (matches.some(m => m.phase === 'group')) { setMessage('A fase de grupos já foi gerada. Para evitar duplicidade, não gere novamente.'); return; }
    const randomized = shuffle(eligible);
    const groupAssignments = [];
    for (let g = 0; g < 3; g++) {
      const code = ['A', 'B', 'C'][g];
      randomized.slice(g * 8, g * 8 + 8).forEach(reg => groupAssignments.push({ id: reg.id, group_code: code }));
    }
    setBusy(true);
    for (const assignment of groupAssignments) {
      const { error } = await supabase.from('registrations').update({ group_code: assignment.group_code }).eq('id', assignment.id);
      if (error) { setBusy(false); setMessage(error.message); return; }
    }
    const regById = new Map(eligible.map(r => [r.id, r]));
    const schedule = [];
    for (const code of ['A', 'B', 'C']) {
      const players = groupAssignments.filter(a => a.group_code === code).map(a => {
        const reg = regById.get(a.id); return { id: reg.user_id, name: reg.profiles?.nickname || reg.profiles?.full_name || 'Atleta' };
      });
      schedule.push(...makeGroupSchedule(players, code));
    }
    const rows = schedule.map(game => ({
      tournament_id: event.id, round: `Grupo ${game.groupCode} - Rodada ${game.round}`,
      match_no: game.matchNo, team_a: game.teamA.map(p => p.name).join(' / '), team_b: game.teamB.map(p => p.name).join(' / '),
      score_a: 0, score_b: 0, winner: '', created_by: session.user.id,
      phase: 'group', group_code: game.groupCode, round_no: game.round,
      team_a_user_ids: game.teamA.map(p => p.id), team_b_user_ids: game.teamB.map(p => p.id), played: false
    }));
    const { error } = await supabase.from('matches').insert(rows);
    setBusy(false); setMessage(error?.message || 'Grupos sorteados e 7 rodadas geradas: 42 partidas no total.'); refreshEvent();
  }

  const isAssistant = officials.some(o => o.user_id === session?.user?.id && o.role === 'assistant_referee');
  const canPublishScores = profile?.role === 'admin' || isAssistant;
  const standings = useMemo(() => calculateStandings(registrations, matches, standingsOverrides), [registrations, matches, standingsOverrides]);

  async function saveStandingOverride(player) {
    if (profile?.role !== 'admin' || !event) return;
    const payload = { tournament_id: event.id, user_id: player.id, group_code: player.group_code, wins: Number(player.wins), saldo: Number(player.saldo), games_for: Number(player.gamesFor), games_against: Number(player.gamesAgainst), manual_position: player.manualPosition === '' || player.manualPosition == null ? null : Number(player.manualPosition), updated_by: session.user.id };
    if (!['A','B','C'].includes(payload.group_code) || ![payload.wins,payload.saldo,payload.games_for,payload.games_against].every(Number.isFinite) || (payload.manual_position !== null && (!Number.isInteger(payload.manual_position) || payload.manual_position < 1 || payload.manual_position > 24))) { setMessage('Confira os valores do ranking. A posição manual deve ser de 1 a 24.'); return; }
    setBusy(true);
    const { error } = await supabase.from('tournament_standings_overrides').upsert(payload, { onConflict: 'tournament_id,user_id' });
    setBusy(false);
    if (error) setMessage(`Não foi possível salvar o ranking: ${error.message}`);
    else { setMessage(`Classificação de ${player.name} atualizada.`); await refreshEvent(); }
  }

  async function assignAssistant(e) {
    e.preventDefault();
    if (!selectedOfficial || !event) return;
    const { error } = await supabase.from('tournament_officials').insert({
      tournament_id: event.id, user_id: selectedOfficial, role: 'assistant_referee',
      granted_by: session.user.id
    });
    if (error) { setMessage(error.message); return; }
    setMessage('Árbitro assistente designado para este torneio.');
    setSelectedOfficial('');
    refreshEvent();
  }

  async function removeAssistant(official) {
    const { error } = await supabase.from('tournament_officials').delete().eq('id', official.id);
    setMessage(error?.message || 'Acesso de árbitro assistente removido.');
    refreshEvent();
  }
  const liveRankingEvents = useMemo(() => liveEvents(community.tournaments, community.matches, community.players), [community.tournaments, community.matches, community.players]);
  const champions = useMemo(() => computeChampions(liveRankingEvents), [liveRankingEvents]);
  const championOf = name => champions.get(resolveKey(name));

  async function publishScore(e) {
    e.preventDefault(); const match = matches.find(m => m.id === selectedMatch);
    if (!match) return;
    const a = Number(scoreA), b = Number(scoreB);
    const max = match.phase === 'group' ? 4 : 6;
    if (a === b || a > max || b > max || Math.max(a, b) !== max) { setMessage(`Placar inválido. A partida deve terminar em ${max} games, sem empate.`); return; }
    const { error } = await supabase.from('matches').update({ score_a: a, score_b: b, winner: a > b ? 'A' : 'B', played: true }).eq('id', match.id);
    setMessage(error?.message || 'Resultado publicado.'); refreshEvent();
  }

  async function generateKnockout() {
    if (matches.some(m => m.phase === 'quarterfinal')) { setMessage('O mata-mata já foi gerado.'); return; }
    const groupGames = matches.filter(m => m.phase === 'group');
    if (groupGames.length !== 42 || groupGames.some(m => !m.played)) { setMessage('Finalize os resultados das 42 partidas da fase de grupos antes de gerar o mata-mata.'); return; }
    const cutoffTie = ['A', 'B', 'C'].some(code => { const rows = standings[code] || []; return (rows[4] && rows[5] && comparePlayers(rows[4], rows[5]) === 0) || (rows[5] && rows[6] && comparePlayers(rows[5], rows[6]) === 0); });
    const sixth = ['A', 'B', 'C'].map(code => (standings[code] || [])[5]).filter(Boolean).sort(comparePlayers);
    if (cutoffTie || (sixth[0] && sixth[1] && comparePlayers(sixth[0], sixth[1]) === 0)) { setMessage('Há empate exato em um critério de corte. É necessário definir o desempate antes de sortear o mata-mata.'); return; }
    const qualified = qualifyPlayers(standings);
    if (qualified.length !== 16) { setMessage('Não foi possível encontrar os 16 classificados. Confira a classificação dos grupos.'); return; }
    const draw = shuffle(qualified);
    const rows = [];
    for (let i = 0; i < 4; i++) {
      const teamA = draw.slice(i * 4, i * 4 + 2);
      const teamB = draw.slice(i * 4 + 2, i * 4 + 4);
      rows.push({ tournament_id: event.id, round: 'Quartas de final', match_no: i + 1,
        team_a: teamA.map(p => p.name).join(' / '), team_b: teamB.map(p => p.name).join(' / '), score_a: 0, score_b: 0, winner: '', created_by: session.user.id,
        phase: 'quarterfinal', round_no: 1, team_a_user_ids: teamA.map(p => p.id), team_b_user_ids: teamB.map(p => p.id), played: false });
    }
    const { error } = await supabase.from('matches').insert(rows);
    setMessage(error?.message || 'Sorteio aleatório das 8 duplas fixas concluído. Quatro quartas de final geradas.'); refreshEvent();
  }

  async function advanceKnockout() {
    const phaseOrder = ['quarterfinal', 'semifinal', 'final'];
    const labels = { semifinal: 'Semifinal', final: 'Final' };
    const existing = phaseOrder.filter(phase => matches.some(match => match.phase === phase));
    const latest = existing.at(-1);
    if (!latest || latest === 'final') { setMessage('Não há próxima fase para gerar.'); return; }
    const games = matches.filter(match => match.phase === latest);
    if (games.some(match => !match.played)) { setMessage('Publique todos os resultados da fase atual antes de avançar.'); return; }
    const winners = games.map(match => ({
      ids: match.score_a > match.score_b ? match.team_a_user_ids : match.team_b_user_ids,
      name: match.score_a > match.score_b ? match.team_a : match.team_b
    }));
    const next = phaseOrder[phaseOrder.indexOf(latest) + 1];
    const rows = [];
    for (let i = 0; i < winners.length; i += 2) {
      const a = winners[i], b = winners[i + 1];
      if (!a || !b) continue;
      rows.push({ tournament_id: event.id, round: labels[next], match_no: i / 2 + 1,
        team_a: a.name, team_b: b.name, score_a: 0, score_b: 0, winner: '', created_by: session.user.id,
        phase: next, round_no: 1, team_a_user_ids: a.ids, team_b_user_ids: b.ids, played: false });
    }
    const { error } = await supabase.from('matches').insert(rows);
    setMessage(error?.message || `${labels[next]} gerada com os vencedores da fase anterior.`); refreshEvent();
  }

  async function finishTournament() {
    if (!window.confirm('Encerrar o torneio agora? O prazo de 30 minutos para quitar dinheiro/convocação começará a contar.')) return;
    const endedAt = new Date().toISOString();
    const { error } = await supabase.from('tournaments').update({ ended_at: endedAt, status: 'finished' }).eq('id', event.id);
    if (!error) setEvent({ ...event, ended_at: endedAt, status: 'finished' });
    setMessage(error?.message || 'Torneio encerrado. A automação verificará as pendências após 30 minutos.'); loadEvents();
  }

  if (!supabase) return <main className="wrap"><section className="card"><h1>Super 8 · Opção Quadras</h1><h2>Configure o Supabase</h2><p>Defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY no ambiente. Consulte o README para instalação.</p></section></main>;

  return <main className="wrap">
    <header className="brand"><img src="/logo-opcao-quadras.jpg" alt="Opção Quadras"/><div><h1>Super 8 · Opção Quadras</h1><p>Inscrições, pagamentos, grupos e resultados</p></div>{session && <button className="outline" onClick={signOut}>Sair</button>}</header>
    {message && <div className="notice" role="status">{message}<button onClick={() => setMessage('')} aria-label="Fechar">×</button></div>}
    {!session ? <section className="auth card"><h2>{authMode === 'login' ? 'Entrar' : 'Criar conta'}</h2><form onSubmit={handleAuth}>
      {authMode === 'signup' && <><label>Primeiro nome ou apelido<input name="nickname" autoComplete="nickname" required maxLength="40" placeholder="Como quer ser chamado"/></label><label>WhatsApp com DDD<input name="whatsapp" type="tel" autoComplete="tel" required placeholder="Ex.: 5534999999999"/><small>Inclua código do país e DDD. Exemplo: 55 + DDD + número.</small></label><label className="checklabel"><input type="checkbox" name="whatsapp_consent" required/> Aceito receber mensagens de serviço sobre inscrições, lista de espera e pagamentos pelo WhatsApp.</label></>}
      <label>E-mail<input name="email" type="email" autoComplete="email" required/></label><label>Senha<input name="password" type="password" minLength="8" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} required/></label>
      <button disabled={busy}>{busy ? 'Aguarde…' : authMode === 'login' ? 'Entrar' : 'Cadastrar'}</button></form><button className="link" onClick={() => setAuthMode(authMode === 'login' ? 'signup' : 'login')}>{authMode === 'login' ? 'Não tem conta? Cadastre-se' : 'Já tem conta? Entrar'}</button></section> : <>
      <div className="userline">Olá, <b>{profile?.nickname || profile?.full_name || session.user.email}</b><ChampionBadge champion={championOf(profile?.nickname || profile?.full_name)}/>{profile?.payment_blocked && <span className="tag danger">Pendência financeira: inscrições bloqueadas</span>}</div>
      <nav><button className={tab === 'event' ? 'active' : ''} onClick={() => setTab('event')}>Torneio</button><button className={tab === 'ranking' ? 'active' : ''} onClick={() => setTab('ranking')}>🏆 Ranking</button><button className={tab === 'community' ? 'active' : ''} onClick={() => { setTab('community'); setSelectedPublicPlayer(null); }}>Histórico e jogadores</button><button className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>Meu perfil</button><button className={tab === 'groups' ? 'active' : ''} onClick={() => setTab('groups')}>Grupos e classificação</button>{canPublishScores && <button className={tab === 'scores' ? 'active' : ''} onClick={() => setTab('scores')}>Placares</button>}{profile?.role === 'admin' && <button className={tab === 'admin' ? 'active' : ''} onClick={() => setTab('admin')}>Administração</button>}</nav>
      {tab === 'profile' && <section className="card"><h2>Meu perfil</h2><div className="own-profile-head"><img className="avatar large" src={profile?.avatar_url || '/avatar-default.svg'} alt="Sua foto de perfil"/><label className="upload-label">Alterar foto de perfil<input type="file" accept="image/png,image/jpeg,image/webp" onChange={uploadAvatar} disabled={avatarBusy}/><small>{avatarBusy ? 'Enviando foto…' : 'JPG, PNG ou WEBP; foto original até 25 MB. A imagem é otimizada automaticamente para o site.'}</small></label></div><p>Confira e atualize os dados usados nas inscrições e nos avisos do torneio.</p><form onSubmit={saveProfile} className="formgrid"><label>Primeiro nome ou apelido<input name="nickname" defaultValue={profile?.nickname || profile?.full_name || ''} maxLength="40" required placeholder="Como quer ser chamado"/></label><label>E-mail da conta<input value={session.user.email || ''} readOnly disabled/><small>O e-mail é privado e não aparece no perfil público.</small></label><label>WhatsApp com DDD<input name="whatsapp" type="tel" defaultValue={profile?.whatsapp || ''} required placeholder="Ex.: 5534999999999"/><small>Seu WhatsApp também fica privado.</small></label><div className="profile-actions"><button disabled={busy}>{busy ? 'Salvando…' : 'Salvar alterações'}</button></div></form><div className="privacy-note">Sua senha nunca é exibida. Por segurança, você pode alterá-la abaixo. E-mail e WhatsApp ficam visíveis apenas para você e para administradores.</div><form onSubmit={changePassword} className="formgrid password-form"><label>Nova senha<input name="new_password" type="password" minLength="8" autoComplete="new-password" required/></label><label>Confirmar nova senha<input name="confirm_password" type="password" minLength="8" autoComplete="new-password" required/></label><button disabled={busy}>Alterar senha</button></form><p className="muted">Situação financeira: {profile?.payment_blocked ? 'há pendência — novas inscrições bloqueadas' : 'sem bloqueios registrados'}.</p></section>}
      {tab === 'ranking' && <RankingTab live={liveRankingEvents} players={community.players} champions={champions} currentUserId={session.user.id} isAdmin={profile?.role === 'admin'} annualOverrides={annualRankingOverrides} onSaveAnnual={saveAnnualRanking} onOpenPlayer={id => { setSelectedPublicPlayer(id); setTab('community'); }}/>}
      {tab === 'community' && <section className="card"><h2>Histórico e jogadores</h2>
        {selectedPublicPlayer ? <PlayerPublicProfile champion={championOf(community.players.find(p => p.id === selectedPublicPlayer)?.nickname || community.players.find(p => p.id === selectedPublicPlayer)?.full_name)} player={community.players.find(p => p.id === selectedPublicPlayer)} tournaments={community.tournaments} registrations={community.registrations} matches={community.matches} onBack={() => setSelectedPublicPlayer(null)}/> : <>
          <h3>Jogadores</h3><p className="muted">Todos os participantes cadastrados podem consultar os apelidos, fotos e estatísticas públicas.</p>
          <div className="player-grid">{community.players.filter(player => community.registrations.some(r => r.user_id === player.id && r.status !== 'cancelled')).map(player => { const stats = getPlayerStats(player.id, community.tournaments, community.registrations, community.matches); return <button className="player-card" key={player.id} onClick={() => setSelectedPublicPlayer(player.id)}><img className="avatar" src={player.avatar_url || '/avatar-default.svg'} alt=""/><span className="player-card-name">{player.nickname || player.full_name || 'Atleta'}</span><ChampionBadge champion={championOf(player.nickname || player.full_name)}/><small>{stats.tournamentWins} vitória(s) em Super 8</small><small>{stats.gamesPlayed} jogo(s) disputado(s)</small></button>; })}</div>
          <h3>Torneios já realizados</h3>{community.tournaments.filter(t => t.status === 'finished').length ? community.tournaments.filter(t => t.status === 'finished').map(t => <div className="history-row" key={t.id}><b>{t.name}</b><span>{formatDate(t.event_date)}</span></div>) : <p className="muted">Ainda não há torneios encerrados.</p>}
          <p className="muted">As estatísticas individuais usam partidas com IDs de jogadores vinculados. Resultados antigos sem essa identificação aparecem no histórico geral, mas não entram nas estatísticas individuais.</p><h3>Todos os jogos já disputados</h3>{community.matches.length ? community.matches.map(m => { const t = community.tournaments.find(x => x.id === m.tournament_id); return <div className="match history-match" key={m.id}><small>{t?.name || 'Torneio'} · {m.round}</small><div>{m.team_a} <b>{m.score_a} × {m.score_b}</b> {m.team_b}</div></div>; }) : <p className="muted">Ainda não há partidas com resultado publicado.</p>}
        </>}
      </section>}
      {tab === 'event' && <section className="card"><h2>Torneios disponíveis</h2>{events.length === 0 ? <p>Nenhum torneio cadastrado.</p> : <select value={event?.id || ''} onChange={e => setEvent(events.find(x => x.id === e.target.value))}>{events.map(x => <option key={x.id} value={x.id}>{x.name} · {x.event_date} · {x.status}</option>)}</select>}
        {event && <><div className="eventbox"><h3>{event.name}</h3><p>📅 {event.event_date} · {event.start_time} · {money(event.entry_fee)} · Capacidade: {event.capacity} atletas</p><p>Formato: 3 grupos de 8, 7 rodadas individuais, partidas até 4 games. Mata-mata com 16 atletas, partidas até 6 games.</p></div>
          {profile?.payment_blocked ? <p className="error">Sua conta possui pendência financeira. Quite-a com a organização para voltar a se inscrever.</p> : registrations.some(r => r.user_id === session.user.id && r.status !== 'cancelled') ? null : <button disabled={busy || event.status !== 'open'} onClick={() => setShowPaymentModal(true)}>Inscrever-me / entrar na lista de espera</button>}
          {showPaymentModal && <div className="payment-modal-backdrop"><section className="payment-modal card" role="dialog" aria-modal="true" aria-labelledby="payment-title"><button className="modal-close secondary" onClick={() => setShowPaymentModal(false)} aria-label="Fechar">✕</button><h2 id="payment-title">Pagar inscrição</h2><p>Escolha como deseja pagar sua inscrição de <b>{money(event.entry_fee)}</b>.</p><button className={`payment-choice ${paymentMethod === 'pix' ? 'selected' : ''}`} onClick={() => setPaymentMethod('pix')}><b>Pix</b><small>QR Code e código copia e cola. Prazo: até 5 minutos antes do torneio.</small></button><button className={`payment-choice ${paymentMethod === 'cash' ? 'selected' : ''}`} onClick={() => setPaymentMethod('cash')}><b>Dinheiro no caixa</b><small>Pagamento presencial diretamente no caixa da Opção Quadras, até 30 minutos após o encerramento.</small></button><button className="payment-choice disabled-choice" disabled><b>Cartão</b><small>Pagamento com cartão ficará disponível quando uma plataforma de pagamento for integrada.</small></button><div className="actions"><button disabled={busy} onClick={() => enroll(paymentMethod)}>{busy ? 'Processando…' : 'Confirmar forma de pagamento'}</button><button className="secondary" onClick={() => setShowPaymentModal(false)}>Voltar</button></div></section></div>}
          <h3>Minha inscrição</h3>{registrations.filter(r => r.user_id === session.user.id).length === 0 ? <p>Você ainda não possui inscrição neste torneio.</p> : registrations.filter(r => r.user_id === session.user.id).map(r => { const canCancel = event.status === 'open' && ['pending','confirmed','waitlist','offered'].includes(r.status) && new Date() < dateTime(event.event_date, event.start_time); return <React.Fragment key={r.id}><div className="reg"><div><b>{statusLabel(r.status)}</b><small>Pagamento: {paymentLabel(r.payment_method, r.payment_status)}</small></div><div className="actions">{r.status === 'offered' && <><button onClick={() => respondOffer(r, true)}>Sim, vou jogar</button><button className="red" onClick={() => respondOffer(r, false)}>Não vou jogar</button></>}{canCancel && <button className="red" disabled={busy} onClick={() => cancelOwnRegistration(r)}>Cancelar minha inscrição</button>}</div></div></React.Fragment>; })}
          <h3>Jogadores inscritos ({registrations.filter(r => r.status !== 'cancelled').length})</h3>{registrations.filter(r => r.status !== 'cancelled').map(r => <div className={`reg public-reg ${r.user_id === session.user.id ? 'own-public-reg' : ''}`} key={r.id}><img className="avatar" src={r.profiles?.avatar_url || '/avatar-default.svg'} alt=""/><div className="public-reg-player"><b>{r.profiles?.nickname || r.profiles?.full_name || 'Atleta'}<ChampionBadge champion={championOf(r.profiles?.nickname || r.profiles?.full_name)}/></b><small>{statusLabel(r.status)}</small></div>{r.user_id === session.user.id && <ParticipantPaymentAction registration={r} event={event}/>}<button className="mini secondary profile-action" onClick={() => { setSelectedPublicPlayer(r.user_id); setTab('community'); }}>Ver perfil</button></div>)}
          <h3>Resultados</h3>{matches.filter(m => m.played).map(m => <div className="match" key={m.id}>{m.round}: {m.team_a} <b>{m.score_a} × {m.score_b}</b> {m.team_b}</div>)}
        </>}
      </section>}
      {tab === 'admin' && profile?.role === 'admin' && <>
        <section className="card"><h2>Criar torneio</h2><form onSubmit={createTournament} className="formgrid"><label>Nome<input name="name" defaultValue="Super 8 Opção Quadras" required/></label><label>Data<input name="date" type="date" required/></label><label>Horário de início<input name="time" type="time" defaultValue="18:30" required/></label><label>Valor da inscrição (R$)<input name="fee" type="number" min="0" step="0.01" defaultValue="40" required/></label><label>Chave Pix<input name="pix" placeholder="Chave Pix"/></label><label>Nome do recebedor Pix<input name="pix_merchant_name" maxLength="25" placeholder="Nome igual ao cadastro bancário"/></label><label>Cidade do recebedor Pix<input name="pix_merchant_city" maxLength="15" placeholder="Cidade igual ao cadastro bancário"/></label><button disabled={busy}>Criar torneio</button></form></section>
        {event && <section className="card"><h2>Dados do Pix deste torneio</h2><p className="muted">Preencha o nome e a cidade exatamente como aparecem no cadastro bancário do recebedor. Esses dados são usados para montar o QR Code Pix.</p><form onSubmit={savePixDetails} className="formgrid"><label>Nome do recebedor<input name="pix_merchant_name" maxLength="25" defaultValue={event.pix_merchant_name || ''} required/></label><label>Cidade do recebedor<input name="pix_merchant_city" maxLength="15" defaultValue={event.pix_merchant_city || ''} required/></label><button disabled={busy}>Salvar dados Pix</button></form></section>}
        {event && <section className="card"><h2>Árbitro assistente temporário</h2><p className="muted">Escolha um participante inscrito neste torneio. Ele poderá publicar placares apenas nesta edição, sem acesso à administração.</p><form onSubmit={assignAssistant} className="formgrid"><label>Participante<select required value={selectedOfficial} onChange={e => setSelectedOfficial(e.target.value)}><option value="">Selecione um atleta</option>{registrations.filter(r => r.status !== 'cancelled' && !officials.some(o => o.user_id === r.user_id)).map(r => <option key={r.user_id} value={r.user_id}>{r.profiles?.nickname || r.profiles?.full_name || 'Atleta'}</option>)}</select></label><button disabled={!selectedOfficial}>Promover a árbitro assistente</button></form><h3>Árbitros assistentes deste torneio</h3>{officials.length ? officials.map(o => { const athlete = registrations.find(r => r.user_id === o.user_id); return <div className="reg" key={o.id}><b>{athlete?.profiles?.nickname || athlete?.profiles?.full_name || 'Atleta'}</b><button className="mini red" onClick={() => removeAssistant(o)}>Remover acesso</button></div>; }) : <p className="muted">Nenhum árbitro assistente designado.</p>}</section>}
        <section className="card"><h2>Inscritos e pagamentos ({registrations.length})</h2>{registrations.map(r => <div className="reg" key={r.id}><div><b>{r.profiles?.nickname || r.profiles?.full_name || 'Atleta'}</b><small>{r.profiles?.email} · WhatsApp: {r.profiles?.whatsapp || 'não cadastrado'}</small><small>{statusLabel(r.status)} · {paymentLabel(r.payment_method, r.payment_status)}{r.profiles?.payment_blocked ? ' · BLOQUEADO' : ''}</small></div><div className="actions">{r.payment_status !== 'paid' && <button className="mini" onClick={() => updatePayment(r, true)}>Confirmar recebimento</button>}{r.payment_status === 'paid' && <button className="mini secondary" onClick={() => updatePayment(r, false)}>Marcar pendente</button>}{!['cancelled', 'waitlist'].includes(r.status) && <button className="mini red" onClick={() => cancelRegistration(r)}>Liberar vaga</button>}</div></div>)}</section>
        <section className="card"><h2>Automação do torneio</h2><p>A convocação e os prazos são executados pela função agendada do Supabase depois de configurar as variáveis e o cron, conforme o README.</p><div className="actions"><button onClick={generateGroups} disabled={busy}>Sortear 3 grupos e gerar 7 rodadas</button><button className="secondary" onClick={finishTournament}>Encerrar torneio</button></div></section>
      </>}
      {tab === 'groups' && <section className="card"><h2>Classificação individual</h2><p>Critérios: vitórias, saldo de games e games a favor. Os 5 primeiros de cada grupo avançam; o melhor 6º colocado completa os 16.</p>{['A', 'B', 'C'].map(code => <StandingsTable key={code} title={`Grupo ${code}`} players={standings[code] || []} isAdmin={profile?.role === 'admin'} onSave={saveStandingOverride} />)}{profile?.role === 'admin' && <><button onClick={generateKnockout} disabled={busy}>Sortear 16 classificados e gerar quartas</button><p className="muted">O melhor entre os três 6º colocados é escolhido pelos mesmos critérios de classificação.</p></>}</section>}
      {tab === 'scores' && canPublishScores && <section className="card"><h2>Publicar resultados</h2><form onSubmit={publishScore} className="formgrid"><label>Partida<select required value={selectedMatch} onChange={e => setSelectedMatch(e.target.value)}><option value="">Selecione</option>{matches.filter(m => !m.played).map(m => <option key={m.id} value={m.id}>{m.round} · {m.team_a} × {m.team_b}</option>)}</select></label><label>Games dupla A<input type="number" min="0" max={selectedMatch && matches.find(m => m.id === selectedMatch)?.phase === 'group' ? 4 : 6} value={scoreA} onChange={e => setScoreA(e.target.value)} required/></label><label>Games dupla B<input type="number" min="0" max={selectedMatch && matches.find(m => m.id === selectedMatch)?.phase === 'group' ? 4 : 6} value={scoreB} onChange={e => setScoreB(e.target.value)} required/></label><button disabled={!selectedMatch}>Publicar placar</button></form>{profile?.role === 'admin' && <div className="actions topgap"><button className="secondary" onClick={advanceKnockout}>Gerar próxima fase do mata-mata</button></div>}<h3>Partidas</h3>{matches.map(m => <div className="match" key={m.id}>{m.round} · {m.team_a} {m.played ? `${m.score_a} × ${m.score_b}` : '—'} {m.team_b} {!m.played && <span className="tag">Aguardando placar</span>}</div>)}</section>}
    </>}
    <footer>Super 8 · Opção Quadras — versão de desenvolvimento. Revise as configurações antes de publicar.</footer>
  </main>;
}

// ---------- Campeão, invicto e ranking ----------
// ---------- Campeão, invicto e ranking (lógica em ranking.js) ----------
function ChampionBadge({ champion, showEdition = false }) {
  if (!champion) return null;
  const invicto = champion.streak >= 2;
  const title = invicto
    ? `${champion.streak} edições seguidas do Super 8 vencidas`
    : `Campeão do Super 8 de ${formatDate(champion.edition?.event_date)}`;
  return <span className={`champion-badge ${invicto ? 'invicto' : ''}`} title={title}>{champion.tag}{showEdition && <small> · {invicto ? `${champion.streak} títulos seguidos` : `Super 8 de ${formatDate(champion.edition?.event_date)}`}</small>}</span>;
}

function RankingTab({ live, players, champions, currentUserId, isAdmin, annualOverrides, onSaveAnnual, onOpenPlayer }) {
  const quarters = useMemo(() => availableQuarters(live), [live]);
  const years = useMemo(() => [...new Set(quarters.map(q => q.year))], [quarters]);
  const [period, setPeriod] = useState(`q-${quarters[0].year}-${quarters[0].q}`);
  const [editingAnnual, setEditingAnnual] = useState(false);
  const [annualDraft, setAnnualDraft] = useState([]);
  const isGeneral = period.startsWith('g-');
  const [, a, b] = period.split('-');
  const quarter = useMemo(() => isGeneral ? null : buildQuarter(Number(a), Number(b), live, players), [period, live, players]);
  const general = useMemo(() => isGeneral ? buildGeneral(Number(a), live, players) : null, [period, live, players]);
  const baseRows = isGeneral ? general : quarter.rows;
  const rows = isGeneral && annualOverrides?.[Number(a)] ? annualOverrides[Number(a)].map(r => ({ ...r, total: (r.tri || []).reduce((sum, value) => sum + Number(value || 0), 0) })).sort((x,y) => y.total - x.total) : baseRows;
  const heads = isGeneral ? ['1º tri.', '2º tri.', '3º tri.', '4º tri.'] : quarter.events.map(e => e.label);
  const cells = r => isGeneral ? r.tri : r.pts;
  const greenCount = isGeneral ? 16 : 3;
  const colSpan = heads.length + 3;
  const title = isGeneral ? `Ranking geral ${a}` : `Ranking ${quarterLabel(Number(a), Number(b)).replace('º', '°')}`;
  const subtitle = isGeneral ? 'premiações: troféus e dinheiro (100% da arrecadação)' : 'premiações: troféus, primeiro, segundo e terceiro lugar';
  const reigning = [...champions.values()];
  const latestRows = useMemo(() => buildQuarter(quarters[0].year, quarters[0].q, live, players).rows, [quarters, live, players]);
  return <section className="card ranking-card">
    <h2>🏆 Ranking Super 8</h2>
    {isAdmin && isGeneral && <div className="annual-admin-tools"><button type="button" className="secondary" onClick={() => { setAnnualDraft(rows.map(r => ({ key: r.key, name: r.name, userId: r.userId || null, tri: [...(r.tri || [0,0,0,0])].map(v => Number(v || 0)) }))); setEditingAnnual(v => !v); }}>{editingAnnual ? 'Fechar edição anual' : '✏️ Editar ranking anual'}</button>{editingAnnual && <div className="annual-edit-panel"><p className="muted">Edite os pontos de cada trimestre. O total e a posição são recalculados automaticamente.</p><div className="tablewrap"><table><thead><tr><th>Atleta</th><th>1º tri.</th><th>2º tri.</th><th>3º tri.</th><th>4º tri.</th></tr></thead><tbody>{annualDraft.map((r, i) => <tr key={r.key}><td>{r.name}</td>{r.tri.map((v,j) => <td key={j}><input aria-label={`${r.name}, trimestre ${j+1}`} type="number" min="0" value={v} onChange={e => setAnnualDraft(old => old.map((item,k) => k === i ? { ...item, tri: item.tri.map((n,x) => x === j ? Number(e.target.value) : n) } : item))}/></td>)}</tr>)}</tbody></table></div><div className="profile-actions"><button type="button" onClick={() => onSaveAnnual(Number(a), annualDraft)}>Salvar ranking anual</button><button type="button" className="secondary" onClick={() => setEditingAnnual(false)}>Cancelar</button></div></div>}</div>}
    <label className="period-select">Ver ranking
      <select value={period} onChange={e => setPeriod(e.target.value)}>
        {quarters.map(q => <option key={`q-${q.year}-${q.q}`} value={`q-${q.year}-${q.q}`}>{quarterLabel(q.year, q.q)}</option>)}
        {years.map(y => <option key={`g-${y}`} value={`g-${y}`}>Geral {y}</option>)}
      </select>
    </label>
    {reigning.length > 0 && <div className="champion-highlight">
      <span>👑 Campeões da última edição · Super 8 de {formatDate(reigning[0].edition?.event_date)}</span>
      {[...champions.entries()].map(([key, champion]) => <div className="champion-line" key={key}><b>{latestRows.find(r => r.key === key)?.name || key}</b><ChampionBadge champion={champion} showEdition/></div>)}
    </div>}
    <p className="muted">Pontuação por edição: campeão {POINTS.champion} · vice {POINTS.runnerUp} · semifinal {POINTS.semifinal} · quartas de final {POINTS.quarterfinal}.</p>
    <div className="tablewrap sheet-wrap">
      <table className="sheet">
        <thead>
          <tr className="sheet-title"><th colSpan={colSpan}>{title}</th></tr>
          <tr className="sheet-sub"><th colSpan={colSpan}>{subtitle}</th></tr>
          <tr className="sheet-head"><th className="sheet-pos"></th><th className="sheet-name">Atleta</th>{heads.map(h => <th key={h}>{h}</th>)}<th>Total</th></tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={colSpan} className="sheet-empty">Ainda não há pontos neste período.</td></tr>}
          {rows.map((r, i) => <tr key={r.key} className={`${i < greenCount ? 'sheet-top' : ''} ${r.userId && r.userId === currentUserId ? 'sheet-me' : ''}`}>
            <td className="sheet-pos">{i + 1}</td>
            <td className="sheet-name">{r.userId
              ? <button type="button" className="rank-player" onClick={() => onOpenPlayer(r.userId)}>{r.name}</button>
              : <span>{r.name}</span>}<ChampionBadge champion={champions.get(r.key)}/></td>
            {cells(r).map((v, j) => <td key={j}>{v || ''}</td>)}
            <td className="sheet-total">{r.total}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </section>;
}

function formatDate(value) {
  if (!value) return 'Data não informada';
  const date = new Date(`${value}T12:00:00`);
  return date.toLocaleDateString('pt-BR');
}

function getPlayerStats(playerId, tournaments, registrations, matches) {
  const playedMatches = matches.filter(m => m.played &&
    [...(m.team_a_user_ids || []), ...(m.team_b_user_ids || [])].includes(playerId));
  const tournamentIds = new Set(playedMatches.map(m => m.tournament_id));
  const wins = matches.filter(m => m.phase === 'final' && m.played &&
    ((m.winner === 'A' && (m.team_a_user_ids || []).includes(playerId)) ||
     (m.winner === 'B' && (m.team_b_user_ids || []).includes(playerId))));
  return { tournamentsPlayed: tournamentIds.size, gamesPlayed: playedMatches.length, tournamentWins: wins.length, wins };
}

function PlayerPublicProfile({ player, champion, tournaments, registrations, matches, onBack }) {
  if (!player) return <><button className="secondary" onClick={onBack}>Voltar</button><p>Perfil não encontrado.</p></>;
  const stats = getPlayerStats(player.id, tournaments, registrations, matches);
  const playedTournamentIds = new Set(matches.filter(m => m.played &&
    [...(m.team_a_user_ids || []), ...(m.team_b_user_ids || [])].includes(player.id)).map(m => m.tournament_id));
  const playerMatches = matches.filter(m => m.played &&
    [...(m.team_a_user_ids || []), ...(m.team_b_user_ids || [])].includes(player.id));
  return <><button className="secondary" onClick={onBack}>← Voltar aos jogadores</button><div className="public-profile"><img className="avatar profile-avatar" src={player.avatar_url || '/avatar-default.svg'} alt=""/><h3>{player.nickname || player.full_name || 'Atleta'}</h3><ChampionBadge champion={champion} showEdition/><div className="stats-grid"><div><b>{stats.tournamentsPlayed}</b><small>Torneios disputados</small></div><div><b>{stats.gamesPlayed}</b><small>Jogos disputados</small></div><div><b>{stats.tournamentWins}</b><small>Vitórias em Super 8</small></div></div></div><h3>Torneios disputados</h3>{[...playedTournamentIds].map(id => { const tournament = tournaments.find(t => t.id === id); return tournament ? <div className="history-row" key={id}><b>{tournament.name}</b><span>{formatDate(tournament.event_date)}</span></div> : null; })}<h3>Jogos disputados</h3>{playerMatches.length ? playerMatches.map(m => <div className="match" key={m.id}><small>{tournaments.find(t => t.id === m.tournament_id)?.name || 'Torneio'} · {m.round}</small><div>{m.team_a} <b>{m.score_a} × {m.score_b}</b> {m.team_b}</div></div>) : <p className="muted">Não há partidas individuais vinculadas a este jogador.</p>}</>;
}


function pixTlv(id, value) {
  const text = String(value ?? '');
  return `${id}${String(text.length).padStart(2, '0')}${text}`;
}

function pixCrc16(payload) {
  let crc = 0xFFFF;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
    crc &= 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function buildPixPayload(key, amount, merchantName, merchantCity) {
  const clean = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, '').trim().toUpperCase();
  const name = clean(merchantName).slice(0, 25);
  const city = clean(merchantCity).slice(0, 15);
  if (!key || !name || !city || Number(amount) <= 0) return '';
  const merchantAccount = pixTlv('00', 'br.gov.bcb.pix') + pixTlv('01', key.trim());
  const amountText = Number(amount).toFixed(2);
  const payload = '000201' + pixTlv('26', merchantAccount) + '52040000' + '5303986' +
    pixTlv('54', amountText) + '5802BR' + pixTlv('59', name) + pixTlv('60', city) + '6304';
  return payload + pixCrc16(payload);
}


function ParticipantPaymentAction({ registration, event }) {
  const [expanded, setExpanded] = useState(false);
  const r = registration;
  const isPaid = r.payment_status === 'paid';
  const isWaiting = r.status === 'waitlist' || r.status === 'offered';
  const methodName = r.payment_method === 'cash' ? 'Dinheiro no caixa' : r.payment_method === 'waitlist' ? 'A combinar após convocação' : 'Pix';

  return <>
    <button
      type="button"
      className={`mini payment-action-btn ${isPaid ? 'is-paid' : ''}`}
      onClick={() => setExpanded(value => !value)}
      aria-expanded={expanded}
    >
      {isPaid ? 'Pagamento confirmado' : expanded ? 'Fechar pagamento' : 'Pagar inscrição'}
    </button>
    {expanded && <div className="payment-details" aria-label="Detalhes do pagamento da sua inscrição">
      <div className="payment-details-heading">
        <b>{money(event.entry_fee)}</b>
        <span className={isPaid ? 'payment-inline-status paid' : 'payment-inline-status'}>{isPaid ? 'Pago' : r.payment_status === 'overdue' ? 'Em atraso' : 'Pendente'}</span>
      </div>
      <p>Forma de pagamento: <b>{methodName}</b></p>
      {isPaid ? <p className="payment-confirmed-inline">✓ Pagamento confirmado. Obrigado!</p>
        : isWaiting ? <p>Não faça pagamento ainda. Primeiro confirme sua vaga quando receber a convocação.</p>
        : r.payment_method === 'cash' ? <p>Você escolheu dinheiro. Faça o pagamento diretamente no caixa da Opção Quadras. O prazo é até 30 minutos após o encerramento do torneio.</p>
        : r.payment_method === 'pix' ? <PixPayment pixKey={event.pix_key} merchantName={event.pix_merchant_name} merchantCity={event.pix_merchant_city} amount={event.entry_fee} tournamentName={event.name}/>
        : <p>Consulte a organização para confirmar a forma de pagamento.</p>}
    </div>}
  </>;
}

function PixPayment({ pixKey, merchantName, merchantCity, amount, tournamentName }) {
  const [qrCode, setQrCode] = useState('');
  const [payload, setPayload] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  useEffect(() => {
    let active = true;
    const code = buildPixPayload(pixKey, amount, merchantName, merchantCity);
    setPayload(code);
    if (!code) { setQrCode(''); return () => { active = false; }; }
    QRCode.toDataURL(code, { errorCorrectionLevel: 'M', margin: 2, width: 260 })
      .then(url => { if (active) setQrCode(url); })
      .catch(() => { if (active) setQrCode(''); });
    return () => { active = false; };
  }, [pixKey, merchantName, merchantCity, amount]);
  async function copyPix() {
    try {
      await navigator.clipboard.writeText(payload);
      setCopyMessage('Código Pix copia e cola copiado!');
    } catch {
      setCopyMessage('Não foi possível copiar automaticamente. Selecione e copie o código.');
    }
  }
  async function copyPixKey() {
    try {
      await navigator.clipboard.writeText(pixKey || '');
      setCopyMessage('Chave Pix copiada!');
    } catch {
      setCopyMessage('Não foi possível copiar automaticamente. Selecione a chave Pix e copie.');
    }
  }
  if (!pixKey) return <p className="pix-warning">A organização ainda não cadastrou a chave Pix deste torneio.</p>;
  return <div className="pix-payment">
    <h4>Pagamento via Pix</h4>
    <div className="pix-key-line"><span><small>Chave Pix para enviar o valor</small><b>{pixKey}</b></span><button type="button" className="secondary mini" onClick={copyPixKey}>Copiar chave</button></div>
    {merchantName && merchantCity ? <>
      {qrCode ? <img className="pix-qr" src={qrCode} alt={`QR Code Pix de ${tournamentName}`}/> : <p>Gerando QR Code…</p>}
      <label>Pix copia e cola<textarea readOnly value={payload} rows={4}/></label>
      <button type="button" onClick={copyPix} disabled={!payload}>Copiar código Pix copia e cola</button>
    </> : <p className="pix-warning">A chave Pix está disponível acima. O administrador ainda precisa preencher o nome e a cidade do recebedor para liberar o QR Code e o código copia e cola.</p>}
    {copyMessage && <small className="copy-feedback">{copyMessage}</small>}
    <small>Após pagar, aguarde a confirmação do administrador. O botão ficará verde quando o pagamento for confirmado.</small>
  </div>;
}

function statusLabel(status) { return ({ pending: 'Aguardando pagamento Pix', confirmed: 'Vaga confirmada', waitlist: 'Lista de espera', offered: 'Convocado — aguardando resposta', cancelled: 'Inscrição cancelada' })[status] || status; }
function paymentLabel(method, status) { if (status === 'paid') return 'Pago'; if (status === 'overdue') return 'Em atraso'; if (method === 'cash') return 'Dinheiro — pagar na arena'; if (method === 'waitlist') return 'Convocação — pagar após torneio'; return 'Pix pendente'; }

function calculateStandings(registrations, matches, overrides = []) {
  const result = { A: [], B: [], C: [] };
  const overrideById = new Map((overrides || []).map(row => [row.user_id, row]));
  for (const code of ['A', 'B', 'C']) {
    const players = registrations.filter(r => (overrideById.get(r.user_id)?.group_code || r.group_code) === code).map(r => ({ id: r.user_id, name: r.profiles?.nickname || r.profiles?.full_name || r.profiles?.email || 'Atleta', group_code: code, wins: 0, gamesFor: 0, gamesAgainst: 0, saldo: 0, played: 0, manualPosition: null }));
    const byId = new Map(players.map(p => [p.id, p]));
    for (const match of matches.filter(m => m.phase === 'group' && m.group_code === code && m.played)) {
      for (const id of match.team_a_user_ids || []) { const p = byId.get(id); if (p) { p.gamesFor += match.score_a; p.gamesAgainst += match.score_b; p.played++; if (match.score_a > match.score_b) p.wins++; } }
      for (const id of match.team_b_user_ids || []) { const p = byId.get(id); if (p) { p.gamesFor += match.score_b; p.gamesAgainst += match.score_a; p.played++; if (match.score_b > match.score_a) p.wins++; } }
    }
    players.forEach(p => {
      const manual = overrideById.get(p.id);
      if (manual) {
        p.wins = Number(manual.wins ?? p.wins); p.saldo = Number(manual.saldo ?? p.saldo);
        p.gamesFor = Number(manual.games_for ?? p.gamesFor); p.gamesAgainst = Number(manual.games_against ?? p.gamesAgainst);
        p.manualPosition = manual.manual_position == null ? null : Number(manual.manual_position);
      } else p.saldo = p.gamesFor - p.gamesAgainst;
    });
    players.sort((a, b) => {
      if (a.manualPosition != null || b.manualPosition != null) {
        if (a.manualPosition == null) return 1; if (b.manualPosition == null) return -1;
        if (a.manualPosition !== b.manualPosition) return a.manualPosition - b.manualPosition;
      }
      return comparePlayers(a, b);
    });
    result[code] = players;
  }
  return result;
}
function comparePlayers(a, b) { return b.wins - a.wins || b.saldo - a.saldo || b.gamesFor - a.gamesFor; }
function qualifyPlayers(standings) {
  const direct = ['A', 'B', 'C'].flatMap(code => (standings[code] || []).slice(0, 5));
  const sixth = ['A', 'B', 'C'].map(code => (standings[code] || [])[5]).filter(Boolean).sort(comparePlayers);
  return [...direct, ...sixth.slice(0, 1)];
}
function StandingsTable({ title, players, isAdmin = false, onSave }) {
  const [drafts, setDrafts] = useState({});
  useEffect(() => setDrafts(Object.fromEntries(players.map(p => [p.id, { group_code: p.group_code, wins: p.wins, saldo: p.saldo, gamesFor: p.gamesFor, gamesAgainst: p.gamesAgainst, manualPosition: p.manualPosition ?? '' }]))), [players]);
  const change = (id, field, value) => setDrafts(current => ({ ...current, [id]: { ...current[id], [field]: value } }));
  return <div className="tablewrap"><h3>{title}</h3><table><thead><tr><th>#</th><th>Atleta</th><th>Grupo</th><th>Vit.</th><th>Saldo</th><th>Games a favor</th>{isAdmin && <><th>Games contra</th><th>Posição manual</th><th>Ação</th></>}</tr></thead><tbody>{players.map((p, i) => { const d = drafts[p.id] || p; return <tr key={p.id}><td>{i + 1}</td><td>{p.name}</td>{isAdmin ? <><td><select value={d.group_code} onChange={e => change(p.id, 'group_code', e.target.value)}><option value="A">A</option><option value="B">B</option><option value="C">C</option></select></td><td><input aria-label={`Vitórias de ${p.name}`} type="number" min="0" value={d.wins} onChange={e => change(p.id, 'wins', e.target.value)}/></td><td><input aria-label={`Saldo de ${p.name}`} type="number" value={d.saldo} onChange={e => change(p.id, 'saldo', e.target.value)}/></td><td><input aria-label={`Games a favor de ${p.name}`} type="number" min="0" value={d.gamesFor} onChange={e => change(p.id, 'gamesFor', e.target.value)}/></td><td><input aria-label={`Games contra de ${p.name}`} type="number" min="0" value={d.gamesAgainst} onChange={e => change(p.id, 'gamesAgainst', e.target.value)}/></td><td><input aria-label={`Posição manual de ${p.name}`} type="number" min="1" max="24" placeholder="Auto" value={d.manualPosition} onChange={e => change(p.id, 'manualPosition', e.target.value)}/></td><td><button type="button" className="mini" onClick={() => onSave({ ...p, ...d })}>Salvar</button></td></> : <><td>{p.group_code}</td><td>{p.wins}</td><td>{p.saldo}</td><td>{p.gamesFor}</td></>}</tr>; })}</tbody></table></div>;
}

createRoot(document.getElementById('root')).render(<App/>);
