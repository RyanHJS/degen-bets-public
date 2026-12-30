import assert from 'node:assert/strict';
import test from 'node:test';
import {buildV3} from '../board/assets/v3.mjs';

const receipt = '2026-12-30T07:27:02.000Z';
const game = {
  id: '401910220',
  date: '2026-12-30',
  tip: '2026-12-31T00:00Z',
  status: 'STATUS_SCHEDULED',
  home: {code: 'DET'},
  away: {code: 'NOP'},
  v1: {kind: 'market_blend', homeScore: 107, awayScore: 99},
  odds: {book: 'Draft Kings', homeSpread: -8, total: 208, fetchedAt: receipt},
};
const v2 = {
  id: game.id, date: game.date, homeCode: 'DET', awayCode: 'NOP', status: 'experimental',
  homeScore: 108, awayScore: 100, margin: 8, total: 208,
  samples: [[106, 96], [110, 104]],
  simulation: {count: 2, seed: 12, independentAdjustmentWeight: .75},
  comparison: {v1HomeScore: 107, v1AwayScore: 99, homeDelta: 1, awayDelta: 1},
};

test('market-only forecasts use the replacement line and retain paired score errors', t => {
  t.mock.method(Date, 'now', () => Date.parse(receipt));
  const odds = {...game.odds, homeSpread: 4, total: 220, gameId: game.id};
  const result = buildV3(game, v2, 1, odds);
  assert.deepEqual([result.homeScore, result.awayScore, result.margin, result.total], [108, 112, -4, 220]);
  assert.deepEqual(result.samples, [[106, 108], [110, 116]]);
  assert.deepEqual(result.probabilities, {
    homeWin: 0, awayWin: 1, tie: 0, homeCover: .5, awayCover: .5, spreadPush: 0,
    over: .5, under: .5, totalPush: 0, homeBlowout: 0, awayBlowout: 0,
  });
  assert.deepEqual(result.percentiles.margin, {p10: -5.6, p50: -4, p90: -2.4});
  assert.deepEqual(result.comparison, {v1HomeScore: 107, v1AwayScore: 99, homeDelta: 1, awayDelta: 13});
  assert.deepEqual(v2.samples, [[106, 96], [110, 104]]);
});

test('a fresh copy of the original anchor reproduces the saved V2 forecast', t => {
  t.mock.method(Date, 'now', () => Date.parse(receipt));
  const savedV2 = {
    ...v2,
    probabilities: {homeWin: 1, awayWin: 0, tie: 0, homeCover: .5, awayCover: .5, spreadPush: 0,
      over: .5, under: .5, totalPush: 0, homeBlowout: 0, awayBlowout: 0},
    percentiles: {homeScore: {p10: 106.4, p50: 108, p90: 109.6},
      awayScore: {p10: 96.8, p50: 100, p90: 103.2}, margin: {p10: 6.4, p50: 8, p90: 9.6},
      total: {p10: 203.2, p50: 208, p90: 212.8}},
  };
  const odds = {...game.odds, gameId: game.id};
  assert.deepEqual(buildV3(game, savedV2, .25, odds), savedV2);
});

test('zero weight removes the frozen anchor even when the replacement quote is missing', () => {
  const saved = {...game, odds: {...game.odds, homeSpread: -20, total: 210}};
  const result = buildV3(saved, v2, 0, null);
  assert.deepEqual([result.homeScore, result.awayScore, result.margin, result.total], [
    105 + 2 / 3, 101 + 2 / 3, 4, 207 + 1 / 3,
  ]);
  assert.equal(result.probabilities.homeCover, null);
  assert.equal(result.probabilities.over, null);
});

test('history-only V2 has no frozen anchor to remove', () => {
  const history = {...game, v1: {...game.v1, kind: 'history_only'}, odds: null};
  const result = buildV3(history, v2, 0);
  assert.deepEqual([result.homeScore, result.awayScore, result.margin, result.total], [108, 100, 8, 208]);
  assert.deepEqual(result.samples, v2.samples);
});

test('positive weights reject unavailable, stale, future, started, and mismatched quotes', t => {
  t.mock.method(Date, 'now', () => Date.parse(receipt));
  for (const odds of [
    null,
    {...game.odds, gameId: game.id, fetchedAt: '2026-12-30T06:27:01.999Z'},
    {...game.odds, gameId: game.id, fetchedAt: '2026-12-30T07:27:02.001Z'},
    {...game.odds, gameId: 'other'},
    {...game.odds, gameId: game.id, awayCode: 'BOS'},
  ]) assert.equal(buildV3(game, v2, .5, odds), null);
  assert.equal(buildV3({...game, tip: receipt}, v2, .5), null);
  assert.equal(buildV3({...game, odds: {...game.odds, gameId: 'other'}}, v2, .5), null);
});

test('fractional shifts round reproducibly and ties settle for both teams', t => {
  t.mock.method(Date, 'now', () => Date.parse(receipt));
  const history = {...game, v1: {...game.v1, kind: 'history_only'}, odds: null};
  const pairs = Array.from({length: 5000}, () => [109, 101]);
  const odds = {...game.odds, gameId: game.id, homeSpread: 0, total: 201};
  const result = buildV3(history, {...v2, samples: pairs}, 1, odds);
  assert.deepEqual(result.samples, buildV3(history, {...v2, samples: pairs}, 1, odds).samples);
  assert.ok(result.samples.every(row => row.every(Number.isInteger) && row[0] !== row[1]));
  assert.ok(Math.abs(result.probabilities.homeWin - .5) < .04);
  assert.equal(result.probabilities.tie, 0);
});
