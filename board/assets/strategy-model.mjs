import {evaluateBet} from './risk.mjs';

const DRAW_COUNT = 5000;
const cents = dollars => Math.round(dollars * 100);
const ticketReturnCents = (ticket, stake, priceFor) =>
  Math.round(stake * ticket.reduce((product, leg) => product * priceFor(leg), 1));

function candidatesFor(game, market) {
  return ['home', 'away'].flatMap(side => {
    const price = game.prices[market]?.[side];
    if (!price || !Number.isFinite(price.decimal) || price.decimal <= 1
        || (market === 'spread' && !Number.isFinite(price.line))) return [];
    const leg = {...price, market, side, gameId: game.id, team: game[side].code,
      matchup: `${game.away.code} at ${game.home.code}`};
    const {ev, win, loss} = evaluateBet(game.samples, leg);
    return [{...leg, ev, win, loss}];
  });
}

function settle(leg, scores) {
  const [home, away] = scores;
  const margin = (leg.side === 'home' ? home - away : away - home) + (leg.line ?? 0);
  if (Math.abs(margin) < 1e-8) return 1;
  return margin > 0 ? leg.decimal : 0;
}

function compareLegs(a, b) {
  return b.ev - a.ev || a.gameId.localeCompare(b.gameId);
}

function summarize(scenario, outcomes, rows, stake, budget) {
  const staked = stake * scenario.tickets.length;
  const example = {payoutCents: 0, tickets: []};
  const distribution = Array.from({length: DRAW_COUNT}, (_, row) => {
    let payout = 0;
    for (const ticket of scenario.tickets) {
      const payoutCents = ticketReturnCents(ticket, stake, leg => outcomes.get(leg)[row]);
      payout += payoutCents;
      if (row === 0) {
        const legs = ticket.map(leg => {
          const settled = outcomes.get(leg)[row];
          return {scores: rows.get(leg.gameId)[row], result: settled === 0 ? 'Loss' : settled === 1 ? 'Push' : 'Win'};
        });
        example.tickets.push({payoutCents, legs});
      }
    }
    if (row === 0) example.payoutCents = payout;
    return payout - staked;
  }).sort((a, b) => a - b);
  const drawsAtLeast = netCents => {
    const firstMatch = distribution.findIndex(net => net >= netCents);
    return firstMatch === -1 ? 0 : DRAW_COUNT - firstMatch;
  };
  const profitableDraws = drawsAtLeast(1);
  const nonLosingDraws = drawsAtLeast(0);
  const flatDraws = nonLosingDraws - profitableDraws;
  const losingDraws = DRAW_COUNT - nonLosingDraws;
  const totalNetCents = distribution.reduce((sum, value) => sum + value, 0);
  const totalPayoutCents = totalNetCents + staked * DRAW_COUNT;
  const net = totalNetCents / DRAW_COUNT / 100;
  const profitThresholds = staked ? [25, 50, 100].map(percent => {
    const netCents = Math.ceil(staked * percent / 100);
    return {percent, netCents, draws: drawsAtLeast(netCents)};
  }) : [];
  const bestNetCents = distribution.at(-1);
  const best = {netCents: bestNetCents, draws: drawsAtLeast(bestNetCents)};
  const fullWinTickets = scenario.tickets.map(ticket => ({
    stakeCents: stake, returnCents: ticketReturnCents(ticket, stake, leg => leg.decimal),
  }));
  const fullWin = {
    tickets: fullWinTickets,
    netCents: fullWinTickets.reduce((sum, ticket) => sum + ticket.returnCents, 0) - staked,
  };
  const tailSize = DRAW_COUNT / 20;
  const per100 = draws => draws / DRAW_COUNT * 100;
  return {...scenario, drawCount: DRAW_COUNT, totalPayoutCents, profitableDraws, flatDraws, losingDraws, example,
    profitThresholds, best, fullWin,
    staked: staked / 100, idle: (budget - staked) / 100, net,
    payout: totalPayoutCents / DRAW_COUNT / 100, profitable: per100(profitableDraws),
    flat: per100(flatDraws), losing: per100(losingDraws),
    tail: distribution[tailSize - 1] / 100,
    upside: distribution.slice(-tailSize).reduce((sum, value) => sum + value, 0) / tailSize / 100};
}

export const objectives = {
  downside: {label: 'Least downside', rule: 'Fewest losing slates, then highest 5th-percentile net, then highest average net.',
    rank: (a, b) => a.losing - b.losing || b.tail - a.tail || b.net - a.net},
  profit: {label: 'Most profitable days', rule: 'Most profitable slates, then highest average net.',
    rank: (a, b) => b.profitable - a.profitable || b.net - a.net},
  net: {label: 'Highest average net', rule: 'Highest average net, then fewest losing slates.',
    rank: (a, b) => b.net - a.net || a.losing - b.losing},
  upside: {label: 'Highest upside', rule: 'Highest average net among the best 5% of draws, then highest average net overall.',
    rank: (a, b) => b.upside - a.upside || b.net - a.net},
};

function shuffledRows(game) {
  const rows = game.samples.slice();
  let seed = 2166136261;
  for (const char of game.id) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  for (let i = rows.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const swap = Math.floor(seed / 4294967296 * (i + 1));
    [rows[i], rows[swap]] = [rows[swap], rows[i]];
  }
  return rows;
}

function mixedTickets(favorites, spreads, slots) {
  if (slots < 2) return [];
  const pairs = favorites.flatMap(favorite => spreads
    .filter(spread => favorite.gameId !== spread.gameId)
    .map(spread => [favorite, spread]));
  const gross = pair => (1 + pair[0].ev) * (1 + pair[1].ev);
  const pair = pairs.sort((a, b) => gross(b) - gross(a))[0];
  if (!pair) return [];
  const singles = [];
  const used = new Set();
  while (singles.length < slots - 1) {
    const markets = singles.length % 2 ? [spreads, favorites] : [favorites, spreads];
    const leg = markets.flat().find(item => !used.has(item.gameId));
    if (!leg) break;
    singles.push([leg]);
    used.add(leg.gameId);
  }
  return [...singles, pair];
}

function parlayTickets(legs, size, slots) {
  const tickets = [];
  for (let start = 0; tickets.length < slots && start + size <= legs.length; start += size) {
    tickets.push(legs.slice(start, start + size));
  }
  return tickets;
}

export function compareStrategies(games, {unit, budget, objective, priceTicket}) {
  if (!Number.isFinite(unit) || unit < 0.01 || unit > 1000000) {
    throw new RangeError('Unit must be between $0.01 and $1,000,000.');
  }
  if (!Number.isFinite(budget) || budget < 0 || budget > 1000000) {
    throw new RangeError('Daily budget must be between $0 and $1,000,000.');
  }
  const stake = cents(unit);
  const bankroll = cents(budget);
  const slots = Math.floor(bankroll / stake);
  const favorites = [];
  const spreads = [];
  const modelWinners = [];
  const issues = [];
  let importedLeg;
  let modeledGames = 0;
  for (const game of games) {
    const matchup = `${game.away.code} at ${game.home.code}`;
    if (game.samples?.length !== DRAW_COUNT
        || game.samples.some(row => row?.length !== 2 || !Number.isFinite(row[0]) || !Number.isFinite(row[1]))) {
      issues.push(`${matchup}: paired draws unavailable for the selected model.`);
      continue;
    }
    modeledGames++;
    if (priceTicket?.gameId === game.id && ['home', 'away'].includes(priceTicket.side)
        && ['moneyline', 'spread'].includes(priceTicket.market)
        && Number.isFinite(priceTicket.decimal) && priceTicket.decimal > 1
        && (priceTicket.market === 'moneyline' || Number.isFinite(priceTicket.line))) {
      importedLeg = {...priceTicket, team: game[priceTicket.side].code, matchup,
        line: priceTicket.market === 'spread' ? priceTicket.line : null};
    }
    const moneyline = candidatesFor(game, 'moneyline').sort((a, b) => a.decimal - b.decimal);
    if (moneyline.length === 2 && moneyline[0].decimal < moneyline[1].decimal) favorites.push(moneyline[0]);
    else issues.push(`${matchup}: ${moneyline.length < 2 ? 'missing moneyline price; favorite excluded' : 'even moneyline prices; no favorite'}.`);
    const winner = moneyline.find(leg => leg.win - leg.loss > 1e-8);
    if (winner) modelWinners.push(winner);
    else if (moneyline.length === 1) issues.push(`${matchup}: no priced model winner.`);
    const spread = candidatesFor(game, 'spread').sort(compareLegs);
    if (spread.length) spreads.push(spread[0]);
    if (spread.length < 2) issues.push(`${matchup}: ${spread.length ? 'one spread price missing; only the priced side is eligible' : 'spread prices or lines missing; spread excluded'}.`);
  }
  favorites.sort(compareLegs);
  spreads.sort(compareLegs);
  modelWinners.sort(compareLegs);
  const byGame = new Map();
  for (const leg of [...favorites, ...spreads].sort(compareLegs)) {
    if (!byGame.has(leg.gameId)) byGame.set(leg.gameId, leg);
  }
  const allLegs = [...byGame.values()];
  const scenarios = [
    {id: 'no-bet', name: 'No bet', rule: 'Keep the full budget idle.', tickets: []},
    {id: 'favorites', name: 'Favorite moneylines', rule: 'Take the shorter priced moneyline per game. Rank favorites by model net per dollar.',
      tickets: favorites.slice(0, slots).map(leg => [leg])},
    {id: 'model-winners', name: 'Model-winner moneylines', rule: 'Take the priced team that wins more often than it loses in the model for each game, then rank by model net per dollar.',
      tickets: modelWinners.slice(0, slots).map(leg => [leg])},
    {id: 'spreads', name: 'Spread singles', rule: 'Take the priced spread side with the highest model net per dollar per game, then rank across games.',
      tickets: spreads.slice(0, slots).map(leg => [leg])},
    {id: 'mixed', name: 'Singles + 2-leg parlay', rule: 'Reserve one unit for the highest modeled return cross-game favorite and spread pair. Fill other units with alternating favorite and spread singles from distinct games.',
      tickets: mixedTickets(favorites, spreads, slots)},
    ...[3, 4].map(size => ({
      id: `parlay-${size}`, name: `${size}-leg parlays`,
      rule: `Rank the best eligible favorite or spread per game by model net per dollar. Group into disjoint ${size}-game tickets.`,
      tickets: parlayTickets(allLegs, size, slots),
    })),
  ];
  if (priceTicket) {
    const importedStake = cents(priceTicket.stake);
    const available = importedLeg && importedStake > 0 && importedStake <= bankroll
      && Number.isSafeInteger(Math.round(importedStake * importedLeg.decimal) * DRAW_COUNT);
    scenarios.push({id: 'price-ticket', name: 'Price Lab ticket', stakeCents: available ? importedStake : 0,
      rule: 'Settle the imported single at its supplied price, line and stake.',
      tickets: available ? [[importedLeg]] : []});
  }
  const selected = new Set(scenarios.flatMap(scenario => scenario.tickets.flat()));
  const selectedGames = new Set([...selected].map(leg => leg.gameId));
  const rows = new Map(games.filter(game => selectedGames.has(game.id))
    .map(game => [game.id, shuffledRows(game)]));
  const outcomes = new Map([...selected].map(leg => [leg, rows.get(leg.gameId).map(scores => settle(leg, scores))]));
  const ranked = scenarios.map(scenario => ({...summarize(scenario, outcomes, rows, scenario.stakeCents ?? stake, bankroll),
    available: scenario.id === 'no-bet' || scenario.tickets.length > 0}));
  ranked.sort((a, b) => Number(b.available) - Number(a.available) || objectives[objective].rank(a, b));
  return {scenarios: ranked, issues, modeledGames};
}
