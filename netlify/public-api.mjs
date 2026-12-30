import {oddsFor} from '../board/assets/v3.mjs';

const espn = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/';
const aliases = {GS: 'GSW', NO: 'NOP', NY: 'NYK', SA: 'SAS', UTAH: 'UTA', WSH: 'WAS'};
const teamCode = team => aliases[team?.abbreviation] ?? team?.abbreviation;
const idPattern = /^\d{1,15}$/;
const datePattern = /^\d{4}-\d\d-\d\d$/;
const json = (data, status = 200) => Response.json(data, {
  status, headers: {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'},
});

export async function fetchUpstream(url) {
  const response = await fetch(url, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6000),
    headers: {'Cache-Control': 'no-cache'},
  });
  if (!response.ok) throw new Error('ESPN request failed');
  return response.json();
}

function finalResult(event, date, source, capturedAt) {
  if (typeof event.id !== 'string' || !idPattern.test(event.id)) return null;
  const game = event.competitions?.find(item => item.id === event.id);
  if (game?.status?.type?.name !== 'STATUS_FINAL' || game.status.type.completed !== true) return null;
  const home = game.competitors?.find(team => team.homeAway === 'home');
  const away = game.competitors?.find(team => team.homeAway === 'away');
  const homeCode = teamCode(home?.team), awayCode = teamCode(away?.team);
  if (!homeCode || !awayCode || homeCode === awayCode
      || !/^\d{1,3}$/.test(home?.score) || !/^\d{1,3}$/.test(away?.score)
      || Number(home.score) === Number(away.score)) return null;
  return {id: event.id, date, home: homeCode, away: awayCode, homeScore: Number(home.score),
    awayScore: Number(away.score), capturedAt, source};
}

function injuryReport(groups, game, source, capturedAt) {
  if (!Array.isArray(groups)) return null;
  const teams = groups.flatMap(group => {
    const team = teamCode(group.team);
    if (![game.home.code, game.away.code].includes(team) || !Array.isArray(group.injuries)) return [];
    const players = group.injuries.flatMap(row => {
      const name = row.athlete?.displayName;
      const reportedAt = Date.parse(row.date);
      if (typeof name !== 'string' || !name || typeof row.status !== 'string' || !row.status
          || !Number.isFinite(reportedAt) || reportedAt > Date.parse(capturedAt)) return [];
      return [{name: name.slice(0, 120), status: row.status.slice(0, 60), reportedAt: new Date(reportedAt).toISOString()}];
    });
    return players.length ? [{team, players}] : [];
  });
  return teams.length ? {gameId: game.id, capturedAt, source, teams} : null;
}

export function createApi({read, write, add, list, board, seed = [], fetchUpstream: upstream, now = () => new Date()}) {
  return async function api(request) {
    const url = new URL(request.url);
    const kind = url.pathname.split('/').at(-1);
    const date = url.searchParams.get('date');
    const day = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', dateStyle: 'short'}).format(now());
    const dayDistance = datePattern.test(date ?? '') ? (Date.parse(date) - Date.parse(day)) / 86400000 : NaN;
    const knownDate = board.dates.includes(date);
    const savedResultsDate = kind === 'history' && request.method === 'GET' && seed.some(row => row.date === date);
    if (!['history', 'injuries', 'sportsbook'].includes(kind)) return json({error: 'Unknown endpoint.'}, 404);
    if (!['GET', 'POST'].includes(request.method)) return json({error: 'Use GET or POST.'}, 405);
    if (!(kind === 'history' && request.method === 'GET' && date === null)
        && !(knownDate || savedResultsDate || (kind === 'history' && dayDistance >= -7 && dayDistance <= 0))) {
      return json({error: 'Use a saved slate date or, for results, one of the last eight NBA dates.'}, 400);
    }
    const key = kind + '/' + date;
    try {
      if (kind === 'history') {
        const prefix = date ? 'final/' + date + '/' : 'final/';
        if (request.method === 'POST') {
          const source = espn + 'scoreboard?dates=' + date.replaceAll('-', '');
          const {events} = await upstream(source);
          if (!Array.isArray(events)) throw new Error('Invalid scoreboard');
          const capturedAt = now().toISOString();
          await Promise.all(events.map(event => finalResult(event, date, source, capturedAt))
            .filter(Boolean).map(row => add(prefix + row.id, row)));
        }
        const rows = await Promise.all((await list(prefix)).map(read));
        const byId = new Map(seed.filter(row => !date || row.date === date).map(row => [row.id, row]));
        for (const row of rows.filter(Boolean)) if (!byId.has(row.id)) byId.set(row.id, row);
        return json({results: [...byId.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))});
      }
      if (request.method === 'GET') {
        return json(await read(key) ?? {date, capturedAt: null, games: {}});
      }
      const current = await read(key);
      if (current && now() - Date.parse(current.capturedAt) < 60_000) return json({...current, reused: true});
      const slate = board.games.filter(game => game.date === date && Date.parse(game.tip) > now().getTime());
      if (!slate.length) return json({error: 'This saved slate has no remaining pregame matchups.', previous: current ?? null}, 409);
      let games;
      if (kind === 'sportsbook') {
        const {events} = await upstream(espn + 'scoreboard?dates=' + date.replaceAll('-', ''));
        if (!Array.isArray(events)) throw new Error('Invalid scoreboard');
        games = Object.fromEntries(slate.flatMap(game => {
          const quote = oddsFor(game, events.find(event => event.id === game.id), now().getTime());
          return quote ? [[game.id, quote]] : [];
        }));
      } else {
        const rows = await Promise.allSettled(slate.map(async game => {
          const source = espn + 'summary?event=' + game.id;
          const response = await upstream(source);
          const capture = now();
          const event = response.header?.competitions?.find(item => item.id === game.id);
          if (!event || event.status?.type?.name !== 'STATUS_SCHEDULED'
              || event.status.type.state !== 'pre' || event.status.type.completed !== false
              || Date.parse(event.date) !== Date.parse(game.tip)
              || !['home', 'away'].every(side => event.competitors?.some(team =>
                team.homeAway === side && teamCode(team.team) === game[side].code))
              || capture.getTime() >= Date.parse(game.tip)) return null;
          return injuryReport(response.injuries, game, source, capture.toISOString());
        }));
        games = Object.fromEntries(rows.flatMap(row => row.status === 'fulfilled' && row.value
          ? [[row.value.gameId, row.value]] : []));
      }
      if (!Object.keys(games).length) return json({error: 'No matching pregame data was available.', previous: current ?? null}, 503);
      const result = {date, capturedAt: now().toISOString(), games: {...current?.games, ...games}, updated: Object.keys(games).length};
      await write(key, result);
      return json(result);
    } catch (error) {
      console.error('Public data request failed', kind, error.name);
      return json({error: 'Trusted data or storage is temporarily unavailable. Try again later.'}, 503);
    }
  };
}
