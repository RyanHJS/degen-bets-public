import assert from 'node:assert/strict';
import test from 'node:test';
import * as strategy from '../board/assets/strategy-model.mjs';

const scores = (...pairs) => Array.from({length: 5000}, (_, i) => pairs[i % pairs.length]);
const quote = (decimal, line = null) => ({decimal, line, book: 'Fixture', capturedAt: '2026-12-30T06:00:00Z'});
function game(id, samples, homeSpread = -2) {
  return {
    id, home: {code: id + 'H'}, away: {code: id + 'A'}, samples,
    prices: {
      moneyline: {home: quote(1.5), away: quote(3)},
      spread: {home: quote(2, homeSpread), away: quote(2, -homeSpread)},
    },
  };
}

test('one spread at decimal 2 refunds pushes and stays within the daily budget', () => {
  const slate = [game('A', scores([102, 100], [99, 100], [104, 100], [104, 100]))];
  assert.equal(typeof strategy.compareStrategies, 'function');
  const {scenarios} = strategy.compareStrategies(slate, {unit: 10, budget: 15, objective: 'downside'});
  const spread = scenarios.find(item => item.id === 'spreads');
  assert.deepEqual(
    [spread.staked, spread.idle, spread.payout, spread.net, spread.profitable, spread.flat, spread.losing, spread.tail],
    [10, 5, 12.5, 2.5, 50, 25, 25, -10],
  );
  assert.deepEqual(spread.profitThresholds, [
    {percent: 25, netCents: 250, draws: 2500},
    {percent: 50, netCents: 500, draws: 2500},
    {percent: 100, netCents: 1000, draws: 2500},
  ]);
  assert.deepEqual(spread.best, {netCents: 1000, draws: 2500});
  assert.equal(scenarios[0].id, 'no-bet');
});

test('the mixed strategy voids a push and shares a game result between its single and parlay', () => {
  const slate = [
    game('A', scores([104, 100], [104, 100], [102, 100], [98, 100])),
    game('B', scores([102, 100])),
  ];
  slate[1].prices.moneyline.home = quote(1.1);
  const {scenarios} = strategy.compareStrategies(slate, {unit: 10, budget: 20, objective: 'profit'});
  const mixed = scenarios.find(item => item.id === 'mixed');
  assert.deepEqual(mixed.tickets.map(ticket => ticket.map(leg => [leg.gameId, leg.market])), [
    [['A', 'moneyline']], [['B', 'moneyline'], ['A', 'spread']],
  ]);
  assert.deepEqual([mixed.staked, mixed.profitable, mixed.losing, mixed.tail, mixed.upside], [20, 75, 25, -20, 17]);
  assert.deepEqual(mixed.fullWin, {
    netCents: 1700,
    tickets: [{stakeCents: 1000, returnCents: 1500}, {stakeCents: 1000, returnCents: 2200}],
  });
});

test('a three-leg slate parlay can use one unit and keeps the rest idle', () => {
  const slate = ['A', 'B', 'C'].map(id => game(id, scores([102, 100])));
  const {scenarios} = strategy.compareStrategies(slate, {unit: 10, budget: 50, objective: 'upside'});
  assert.equal(scenarios[0].id, 'parlay-3');
  assert.deepEqual([scenarios[0].staked, scenarios[0].idle, scenarios[0].payout], [10, 40, 33.75]);
});

test('an imported spread uses its own stake, line and price on the shared slate', () => {
  const slate = [game('A', scores([102, 100], [99, 100], [104, 100], [104, 100]))];
  const priceTicket = {gameId: 'A', side: 'home', market: 'spread', line: -2, decimal: 3, stake: 12};
  const settings = {unit: 10, budget: 15, objective: 'net', priceTicket};
  const {scenarios} = strategy.compareStrategies(slate, settings);
  const imported = scenarios.find(item => item.id === 'price-ticket');
  assert.equal(scenarios[0], imported);
  assert.deepEqual(
    [imported.staked, imported.idle, imported.payout, imported.net, imported.profitableDraws, imported.flatDraws, imported.losingDraws],
    [12, 3, 21, 9, 2500, 1250, 1250],
  );
  const spread = scenarios.find(item => item.id === 'spreads');
  assert.deepEqual(imported.example.tickets[0].legs, spread.example.tickets[0].legs);
  const smallerBudget = strategy.compareStrategies(slate, {...settings, budget: 11});
  assert.equal(smallerBudget.scenarios.find(item => item.id === 'price-ticket').available, false);
});

test('a result exposes the exact payout ledger and an actual simulated slate', () => {
  const slate = [game('A', scores([102, 100]))];
  const {scenarios} = strategy.compareStrategies(slate, {unit: 10, budget: 15, objective: 'net'});
  const spread = scenarios.find(item => item.id === 'spreads');
  assert.equal(spread.drawCount, 5000);
  assert.equal(spread.totalPayoutCents, 5_000_000);
  assert.equal(spread.losingDraws, 0);
  assert.deepEqual(spread.example, {
    payoutCents: 1000,
    tickets: [{payoutCents: 1000, legs: [{scores: [102, 100], result: 'Push'}]}],
  });
});

test('model-winner singles can pick the underdog and lead on average net', () => {
  const slate = [game('A', scores([100, 104]))];
  const {scenarios} = strategy.compareStrategies(slate, {unit: 10, budget: 50, objective: 'net'});
  assert.equal(scenarios[0].id, 'model-winners');
  assert.equal(scenarios[0].tickets[0][0].side, 'away');
  assert.equal(scenarios[0].net, 20);
});

test('invalid stake settings are rejected and unpriced markets stay unavailable', () => {
  const slate = [game('A', scores([100, 104]))];
  assert.throws(() => strategy.compareStrategies(slate, {unit: 0, budget: 50, objective: 'net'}), /Unit/);
  assert.throws(() => strategy.compareStrategies(slate, {unit: 10, budget: -1, objective: 'net'}), /budget/);
  slate[0].prices = {};
  const {scenarios, issues} = strategy.compareStrategies(slate, {unit: 10, budget: 50, objective: 'net'});
  assert.deepEqual(scenarios.filter(scenario => scenario.available).map(scenario => scenario.id), ['no-bet']);
  assert.ok(issues.some(issue => /spread prices/.test(issue)));
});
