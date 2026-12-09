import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import './style.css';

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
  useEffect(() => { if (supabase && session) loadEvents(); }, [session]);
  useEffect(() => { if (event && session) refreshEvent(); }, [event, session]);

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

  async function refreshEvent() {
    const { data: regs, error: regsError } = await supabase.from('registrations')
      .select('*, profiles(id,full_name,nickname,email,whatsapp,payment_blocked)')
      .eq('tournament_id', event.id).order('created_at', { ascending: true });
    if (regsError) setMessage(`Não foi possível carregar inscrições: ${regsError.message}`);
    else setRegistrations(regs || []);
    const { data: games, error: matchesError } = await supabase.from('matches')
      .select('*').eq('tournament_id', event.id).order('phase').order('group_code').order('round_no').order('match_no');
    if (!matchesError) setMatches(games || []);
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

  async function enroll() {
    if (!event) return;
    setBusy(true);
    const { data, error } = await supabase.rpc('register_for_tournament_v2', {
      p_tournament_id: event.id, p_payment_method: paymentMethod
    });
    setBusy(false);
    setMessage(error?.message || (data === 'waitlist' ? 'Torneio lotado. Você entrou na lista de espera.' : paymentMethod === 'cash' ? 'Vaga reservada! O pagamento em dinheiro será feito na arena até 30 minutos após o encerramento.' : 'Inscrição registrada. O Pix deve ser pago até 5 minutos antes do início.'));
    refreshEvent();
  }

  async function createTournament(e) {
    e.preventDefault(); const form = new FormData(e.currentTarget);
    setBusy(true);
    const { data, error } = await supabase.from('tournaments').insert({
      name: form.get('name'), event_date: form.get('date'), start_time: form.get('time'),
      capacity: 24, entry_fee: Number(form.get('fee') || 40), pix_key: form.get('pix') || '', status: 'open'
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
        const reg = regById.get(a.id); return { id: reg.user_id, name: reg.profiles?.nickname || reg.profiles?.full_name || reg.profiles?.email || 'Atleta' };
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

  const standings = useMemo(() => calculateStandings(registrations, matches), [registrations, matches]);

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
      <div className="userline">Olá, <b>{profile?.nickname || profile?.full_name || session.user.email}</b>{profile?.payment_blocked && <span className="tag danger">Pendência financeira: inscrições bloqueadas</span>}</div>
      <nav><button className={tab === 'event' ? 'active' : ''} onClick={() => setTab('event')}>Torneio</button>{profile?.role === 'admin' && <><button className={tab === 'admin' ? 'active' : ''} onClick={() => setTab('admin')}>Administração</button><button className={tab === 'groups' ? 'active' : ''} onClick={() => setTab('groups')}>Grupos e classificação</button><button className={tab === 'scores' ? 'active' : ''} onClick={() => setTab('scores')}>Placares</button></>}</nav>
      {tab === 'event' && <section className="card"><h2>Torneios disponíveis</h2>{events.length === 0 ? <p>Nenhum torneio cadastrado.</p> : <select value={event?.id || ''} onChange={e => setEvent(events.find(x => x.id === e.target.value))}>{events.map(x => <option key={x.id} value={x.id}>{x.name} · {x.event_date} · {x.status}</option>)}</select>}
        {event && <><div className="eventbox"><h3>{event.name}</h3><p>📅 {event.event_date} · {event.start_time} · {money(event.entry_fee)} · Capacidade: {event.capacity} atletas</p><p>Formato: 3 grupos de 8, 7 rodadas individuais, partidas até 4 games. Mata-mata com 16 atletas, partidas até 6 games.</p><p>Pix: <b>{event.pix_key || 'Chave não informada'}</b></p></div>
          {profile?.payment_blocked ? <p className="error">Sua conta possui pendência financeira. Quite-a com a organização para voltar a se inscrever.</p> : <><label>Forma de pagamento<select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}><option value="pix">Pix — pagar até 5 minutos antes do início</option><option value="cash">Dinheiro — pagar na arena até 30 minutos após o torneio</option></select></label><button disabled={busy || event.status !== 'open'} onClick={enroll}>Inscrever-me / entrar na lista de espera</button></>}
          <h3>Minha inscrição</h3>{registrations.filter(r => r.user_id === session.user.id).map(r => <div className="reg" key={r.id}><div><b>{statusLabel(r.status)}</b><small>Pagamento: {paymentLabel(r.payment_method, r.payment_status)}</small></div>{r.status === 'offered' && <div className="actions"><button onClick={() => respondOffer(r, true)}>Sim, vou jogar</button><button className="red" onClick={() => respondOffer(r, false)}>Não vou jogar</button></div>}</div>)}
          <h3>Resultados</h3>{matches.filter(m => m.played).map(m => <div className="match" key={m.id}>{m.round}: {m.team_a} <b>{m.score_a} × {m.score_b}</b> {m.team_b}</div>)}
        </>}
      </section>}
      {tab === 'admin' && profile?.role === 'admin' && <>
        <section className="card"><h2>Criar torneio</h2><form onSubmit={createTournament} className="formgrid"><label>Nome<input name="name" defaultValue="Super 8 Opção Quadras" required/></label><label>Data<input name="date" type="date" required/></label><label>Horário de início<input name="time" type="time" defaultValue="18:30" required/></label><label>Valor da inscrição (R$)<input name="fee" type="number" min="0" step="0.01" defaultValue="40" required/></label><label>Chave Pix<input name="pix" placeholder="Chave Pix"/></label><button disabled={busy}>Criar torneio</button></form></section>
        <section className="card"><h2>Inscritos e pagamentos ({registrations.length})</h2>{registrations.map(r => <div className="reg" key={r.id}><div><b>{r.profiles?.nickname || r.profiles?.full_name || 'Atleta'}</b><small>{r.profiles?.email} · WhatsApp: {r.profiles?.whatsapp || 'não cadastrado'}</small><small>{statusLabel(r.status)} · {paymentLabel(r.payment_method, r.payment_status)}{r.profiles?.payment_blocked ? ' · BLOQUEADO' : ''}</small></div><div className="actions">{r.payment_status !== 'paid' && <button className="mini" onClick={() => updatePayment(r, true)}>Confirmar recebimento</button>}{r.payment_status === 'paid' && <button className="mini secondary" onClick={() => updatePayment(r, false)}>Marcar pendente</button>}{!['cancelled', 'waitlist'].includes(r.status) && <button className="mini red" onClick={() => cancelRegistration(r)}>Liberar vaga</button>}</div></div>)}</section>
        <section className="card"><h2>Automação do torneio</h2><p>A convocação e os prazos são executados pela função agendada do Supabase depois de configurar as variáveis e o cron, conforme o README.</p><div className="actions"><button onClick={generateGroups} disabled={busy}>Sortear 3 grupos e gerar 7 rodadas</button><button className="secondary" onClick={finishTournament}>Encerrar torneio</button></div></section>
      </>}
      {tab === 'groups' && profile?.role === 'admin' && <section className="card"><h2>Classificação individual</h2><p>Critérios: vitórias, saldo de games e games a favor. Os 5 primeiros de cada grupo avançam; o melhor 6º colocado completa os 16.</p>{['A', 'B', 'C'].map(code => <StandingsTable key={code} title={`Grupo ${code}`} players={standings[code] || []} />)}<button onClick={generateKnockout} disabled={busy}>Sortear 16 classificados e gerar quartas</button><p className="muted">O melhor entre os três 6º colocados é escolhido pelos mesmos critérios de classificação.</p></section>}
      {tab === 'scores' && profile?.role === 'admin' && <section className="card"><h2>Publicar resultados</h2><form onSubmit={publishScore} className="formgrid"><label>Partida<select required value={selectedMatch} onChange={e => setSelectedMatch(e.target.value)}><option value="">Selecione</option>{matches.filter(m => !m.played).map(m => <option key={m.id} value={m.id}>{m.round} · {m.team_a} × {m.team_b}</option>)}</select></label><label>Games dupla A<input type="number" min="0" max={selectedMatch && matches.find(m => m.id === selectedMatch)?.phase === 'group' ? 4 : 6} value={scoreA} onChange={e => setScoreA(e.target.value)} required/></label><label>Games dupla B<input type="number" min="0" max={selectedMatch && matches.find(m => m.id === selectedMatch)?.phase === 'group' ? 4 : 6} value={scoreB} onChange={e => setScoreB(e.target.value)} required/></label><button disabled={!selectedMatch}>Publicar placar</button></form><div className="actions topgap"><button className="secondary" onClick={advanceKnockout}>Gerar próxima fase do mata-mata</button></div><h3>Partidas</h3>{matches.map(m => <div className="match" key={m.id}>{m.round} · {m.team_a} {m.played ? `${m.score_a} × ${m.score_b}` : '—'} {m.team_b} {!m.played && <span className="tag">Aguardando placar</span>}</div>)}</section>}
    </>}
    <footer>Super 8 · Opção Quadras — versão de desenvolvimento. Revise as configurações antes de publicar.</footer>
  </main>;
}

function statusLabel(status) { return ({ pending: 'Aguardando pagamento Pix', confirmed: 'Vaga confirmada', waitlist: 'Lista de espera', offered: 'Convocado — aguardando resposta', cancelled: 'Inscrição cancelada' })[status] || status; }
function paymentLabel(method, status) { if (status === 'paid') return 'Pago'; if (status === 'overdue') return 'Em atraso'; if (method === 'cash') return 'Dinheiro — pagar na arena'; if (method === 'waitlist') return 'Convocação — pagar após torneio'; return 'Pix pendente'; }

function calculateStandings(registrations, matches) {
  const result = { A: [], B: [], C: [] };
  for (const code of ['A', 'B', 'C']) {
    const players = registrations.filter(r => r.group_code === code).map(r => ({ id: r.user_id, name: r.profiles?.nickname || r.profiles?.full_name || r.profiles?.email || 'Atleta', wins: 0, gamesFor: 0, gamesAgainst: 0, saldo: 0, played: 0 }));
    const byId = new Map(players.map(p => [p.id, p]));
    for (const match of matches.filter(m => m.phase === 'group' && m.group_code === code && m.played)) {
      for (const id of match.team_a_user_ids || []) { const p = byId.get(id); if (p) { p.gamesFor += match.score_a; p.gamesAgainst += match.score_b; p.played++; if (match.score_a > match.score_b) p.wins++; } }
      for (const id of match.team_b_user_ids || []) { const p = byId.get(id); if (p) { p.gamesFor += match.score_b; p.gamesAgainst += match.score_a; p.played++; if (match.score_b > match.score_a) p.wins++; } }
    }
    players.forEach(p => p.saldo = p.gamesFor - p.gamesAgainst);
    players.sort(comparePlayers); result[code] = players;
  }
  return result;
}
function comparePlayers(a, b) { return b.wins - a.wins || b.saldo - a.saldo || b.gamesFor - a.gamesFor; }
function qualifyPlayers(standings) {
  const direct = ['A', 'B', 'C'].flatMap(code => (standings[code] || []).slice(0, 5));
  const sixth = ['A', 'B', 'C'].map(code => (standings[code] || [])[5]).filter(Boolean).sort(comparePlayers);
  return [...direct, ...sixth.slice(0, 1)];
}
function StandingsTable({ title, players }) {
  return <div className="tablewrap"><h3>{title}</h3><table><thead><tr><th>#</th><th>Atleta</th><th>Vit.</th><th>Saldo</th><th>Games a favor</th></tr></thead><tbody>{players.map((p, i) => <tr key={p.id}><td>{i + 1}</td><td>{p.name}</td><td>{p.wins}</td><td>{p.saldo}</td><td>{p.gamesFor}</td></tr>)}</tbody></table></div>;
}

createRoot(document.getElementById('root')).render(<App/>);
