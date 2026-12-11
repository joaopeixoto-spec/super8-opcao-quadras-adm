import { HISTORY, ALIASES } from './rankingHistory.js';

export const POINTS = { champion: 25, runnerUp: 20, semifinal: 15, quarterfinal: 10 };

export const nameKey = name => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
export const resolveKey = name => { const k = nameKey(name); return ALIASES[k] || k; };

const ddmm = iso => { const [, m, d] = iso.split('-'); return `${d}/${m}`; };
const quarterOf = iso => { const [y, m] = iso.split('-').map(Number); return { year: y, q: Math.ceil(m / 3) }; };
export const quarterLabel = (year, q) => `${q}º trimestre ${year}`;

// Torneios criados no site que ainda não estão na planilha histórica, já com os pontos de cada jogador.
// A coluna da edição aparece assim que o torneio é criado. Pontos entram fase a fase: quartas 10, semifinal 15, vice 20, campeão 25.
export function liveEvents(tournaments, matches, players) {
  const nameById = new Map((players || []).map(p => [p.id, p.nickname || p.full_name || 'Atleta']));
  const result = [];
  for (const t of tournaments || []) {
    if (!t.event_date) continue;
    const games = (matches || []).filter(m => m.tournament_id === t.id && m.played && ['quarterfinal', 'semifinal', 'final'].includes(m.phase));
    // A edição entra no ranking assim que o torneio é criado. Os pontos são
    // preenchidos automaticamente conforme cada fase eliminatória recebe resultado.
    const pts = new Map();
    const give = (ids, v) => (ids || []).forEach(id => pts.set(id, Math.max(pts.get(id) || 0, v)));
    const winners = [];
    for (const m of games) {
      const aWon = Number(m.score_a) > Number(m.score_b);
      if (m.phase === 'quarterfinal') { give(m.team_a_user_ids, POINTS.quarterfinal); give(m.team_b_user_ids, POINTS.quarterfinal); }
      else if (m.phase === 'semifinal') { give(m.team_a_user_ids, POINTS.semifinal); give(m.team_b_user_ids, POINTS.semifinal); }
      else {
        give(aWon ? m.team_a_user_ids : m.team_b_user_ids, POINTS.champion);
        give(aWon ? m.team_b_user_ids : m.team_a_user_ids, POINTS.runnerUp);
        winners.push(...((aWon ? m.team_a_user_ids : m.team_b_user_ids) || []));
      }
    }
    result.push({
      iso: t.event_date, label: ddmm(t.event_date), tournamentId: t.id,
      points: [...pts].map(([id, p]) => ({ id, name: nameById.get(id) || 'Atleta', pts: p })),
      winnerNames: winners.map(id => nameById.get(id) || 'Atleta')
    });
  }
  return result.sort((a, b) => a.iso.localeCompare(b.iso) || String(a.tournamentId).localeCompare(String(b.tournamentId)));
}

function linkPlayers(rows, players) {
  for (const p of players || []) {
    const row = rows.get(resolveKey(p.nickname || p.full_name));
    if (row) { row.userId = p.id; row.avatar = p.avatar_url || null; }
  }
}

export function availableQuarters(live) {
  const set = new Map([[`${HISTORY.year}-${HISTORY.quarter}`, { year: HISTORY.year, q: HISTORY.quarter }]]);
  for (const e of live) { const { year, q } = quarterOf(e.iso); set.set(`${year}-${q}`, { year, q }); }
  return [...set.values()].sort((a, b) => b.year - a.year || b.q - a.q);
}

// Tabela de um trimestre: uma coluna por data, mais o total.
export function buildQuarter(year, q, live, players) {
  const isHist = year === HISTORY.year && q === HISTORY.quarter;
  const liveHere = live.filter(e => { const x = quarterOf(e.iso); return x.year === year && x.q === q; });
  const events = [...(isHist ? HISTORY.events.map((e, i) => ({ iso: e.iso, label: e.label, historicalIndex: i })) : []), ...liveHere.map(e => ({ iso: e.iso, label: e.label, tournamentId: e.tournamentId }))];
  const rows = new Map();
  const ensure = (name) => {
    const key = resolveKey(name);
    if (!rows.has(key)) rows.set(key, { key, name, userId: null, avatar: null, pts: Array(events.length).fill(0) });
    return rows.get(key);
  };
  if (isHist) HISTORY.q4.forEach(r => { ensure(r.name).pts.splice(0, r.pts.length, ...r.pts); });
  liveHere.forEach(e => {
    const idx = events.findIndex(x => x.tournamentId === e.tournamentId);
    e.points.forEach(p => { ensure(p.name).pts[idx] = p.pts; });
  });
  linkPlayers(rows, players);
  const list = [...rows.values()].map(r => ({ ...r, total: r.pts.reduce((s, v) => s + v, 0) }));
  list.sort((a, b) => b.total - a.total); // ordenação estável: empates mantêm a ordem da planilha
  return { events, rows: list.filter(r => r.total > 0) };
}

// Tabela geral do ano: uma coluna por trimestre.
export function buildGeneral(year, live, players) {
  const rows = new Map();
  const ensure = name => {
    const key = resolveKey(name);
    if (!rows.has(key)) rows.set(key, { key, name, userId: null, avatar: null, tri: [0, 0, 0, 0] });
    return rows.get(key);
  };
  if (year === HISTORY.year) HISTORY.previous.forEach(r => { const row = ensure(r.name); row.tri[0] = r.t1; row.tri[1] = r.t2; row.tri[2] = r.t3; });
  for (let q = 1; q <= 4; q++) {
    if (year === HISTORY.year && q < HISTORY.quarter) continue;
    buildQuarter(year, q, live, players).rows.forEach(r => { ensure(r.name).tri[q - 1] = r.total; });
  }
  linkPlayers(rows, players);
  const list = [...rows.values()].map(r => ({ ...r, total: r.tri.reduce((s, v) => s + v, 0) }));
  list.sort((a, b) => b.total - a.total);
  return list.filter(r => r.total > 0);
}

// Campeão da edição mais recente (quem tirou 25 pontos). Mantém o título até a próxima final ser decidida.
// Quem vence duas ou mais edições seguidas passa de #campeao para #invicto.
// A chave é o nome normalizado, para funcionar com jogadores da planilha e com contas do site.
export function computeChampions(live) {
  const editions = [
    ...HISTORY.events.map((e, i) => ({ iso: e.iso, winners: HISTORY.q4.filter(r => r.pts[i] === POINTS.champion).map(r => resolveKey(r.name)) })),
    ...live.map(e => ({ iso: e.iso, winners: e.winnerNames.map(resolveKey) }))
  ].filter(e => e.winners.length).sort((a, b) => a.iso.localeCompare(b.iso));
  const result = new Map();
  if (!editions.length) return result;
  const last = editions[editions.length - 1];
  for (const key of last.winners) {
    let streak = 0;
    for (let i = editions.length - 1; i >= 0 && editions[i].winners.includes(key); i--) streak++;
    result.set(key, { streak, tag: streak >= 2 ? '#invicto' : '#campeao', edition: { event_date: last.iso } });
  }
  return result;
}
