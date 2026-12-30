import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createApi} from '../netlify/public-api.mjs';

test('manual results refresh stores only verified finals and retries keep the first capture', async () => {
  const records = new Map();
  const date = '2026-12-29';
  const teams = [
    {homeAway: 'away', team: {abbreviation: 'CHI'}, score: '101'},
    {homeAway: 'home', team: {abbreviation: 'ATL'}, score: '109'},
  ];
  const event = (id, name, completed) => ({
    id,
    date: '2026-12-30T00:00Z',
    competitions: [{id, date: '2026-12-30T00:00Z', competitors: teams, status: {type: {name, completed}}}],
  });
  const api = createApi({
    read: key => records.get(key),
    write: (key, value) => records.set(key, value),
    add: (key, value) => { if (!records.has(key)) records.set(key, value); },
    list: prefix => [...records.keys()].filter(key => key.startsWith(prefix)),
    fetchUpstream: async () => ({events: [event('1001', 'STATUS_FINAL', true), event('1002', 'STATUS_SCHEDULED', false)]}),
    now: () => new Date('2026-12-30T13:00:00Z'),
    board: {dates: [date], games: []},
  });
  const url = new URL('https://public.example/api/history?date=' + date);
  for (let retry = 0; retry < 2; retry++) {
    const response = await api(new Request(url, {method: 'POST'}));
    assert.equal(response.status, 200);
  }
  const history = await (await api(new Request(url))).json();
  assert.deepEqual(history.results.map(({id, homeScore, awayScore, capturedAt}) =>
    [id, homeScore, awayScore, capturedAt]), [['1001', 109, 101, '2026-12-30T13:00:00.000Z']]);
});

test('a failed sportsbook refresh keeps the last verified quote', async () => {
  const date = '2026-12-30', tip = '2026-12-31T00:00Z', id = '1001';
  const game = {id, date, tip, home: {code: 'ATL'}, away: {code: 'CHI'}};
  const quote = (line, odds) => ({close: {line, odds}});
  const book = {provider: {id: '100'},
    moneyline: {home: quote(null, '-150'), away: quote(null, '+130')},
    pointSpread: {home: quote('-3.5', '-110'), away: quote('+3.5', '-110')},
    total: {over: quote('o220.5', '-110'), under: quote('u220.5', '-110')}};
  const competition = {id, date: tip,
    status: {type: {name: 'STATUS_SCHEDULED', completed: false, state: 'pre'}},
    competitors: [{homeAway: 'home', team: {abbreviation: 'ATL'}},
      {homeAway: 'away', team: {abbreviation: 'CHI'}}], odds: [book]};
  let captured = new Date('2026-12-30T18:00:00Z');
  let events = [{id, competitions: [competition]}];
  const records = new Map();
  const api = createApi({board: {dates: [date], games: [game]},
    read: key => records.get(key), write: (key, value) => records.set(key, value),
    fetchUpstream: async () => ({events}), now: () => captured});
  const url = 'https://public.example/api/sportsbook?date=' + date;
  const refreshed = await api(new Request(url, {method: 'POST'}));
  assert.equal(refreshed.status, 200);
  const first = await refreshed.json();
  assert.equal(first.games[id].homeSpread, -3.5);
  captured = new Date('2026-12-30T18:02:00Z');
  events = [];
  assert.equal((await api(new Request(url, {method: 'POST'}))).status, 503);
  assert.deepEqual(await (await api(new Request(url))).json(), first);
});
