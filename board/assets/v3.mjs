const SAVED_MARKET_WEIGHT = .25;
const MAX_QUOTE_AGE_MS = 60 * 60 * 1000;
import {boardData} from './public-data.mjs';
const TEAM_ALIASES = new Map([
  ['GS', 'GSW'], ['NO', 'NOP'], ['NY', 'NYK'],
  ['SA', 'SAS'], ['UTAH', 'UTA'], ['WSH', 'WAS'],
]);

function marketScores(odds) {
  if (!Number.isFinite(odds?.homeSpread) || !Number.isFinite(odds?.total)
      || odds.total <= Math.abs(odds.homeSpread)) return null;
  return [(odds.total - odds.homeSpread) / 2, (odds.total + odds.homeSpread) / 2];
}

function isPregame(game, now) {
  return Date.parse(game.tip) > now && (!game.status || game.status === 'STATUS_SCHEDULED');
}

export function usableMarketOdds(game, odds, now = Date.now()) {
  if (!marketScores(odds) || !isPregame(game, now)) return false;
  const captured = Date.parse(odds.fetchedAt);
  if (!(captured <= now && now - captured <= MAX_QUOTE_AGE_MS)) return false;
  return (odds.gameId === game.id || (odds === game.odds && odds.gameId === undefined))
    && (odds.date === undefined || odds.date === game.date)
    && (odds.tip === undefined || Date.parse(odds.tip) === Date.parse(game.tip))
    && (odds.homeCode === undefined || odds.homeCode === game.home.code)
    && (odds.awayCode === undefined || odds.awayCode === game.away.code);
}

function summarize(samples, odds) {
  const count = samples.length;
  const homeScores = [], awayScores = [], margins = [], totals = [];
  let homeWin = 0, awayWin = 0, homeCover = 0, awayCover = 0, over = 0, under = 0;
  let homeBlowout = 0, awayBlowout = 0;
  for (const [home, away] of samples) {
    const margin = home - away, total = home + away;
    homeScores.push(home);
    awayScores.push(away);
    margins.push(margin);
    totals.push(total);
    homeWin += Number(margin > 0);
    awayWin += Number(margin < 0);
    homeBlowout += Number(margin >= 15);
    awayBlowout += Number(margin <= -15);
    if (odds) {
      homeCover += Number(margin + odds.homeSpread > 0);
      awayCover += Number(margin + odds.homeSpread < 0);
      over += Number(total > odds.total);
      under += Number(total < odds.total);
    }
  }
  const quantiles = values => {
    values.sort((a, b) => a - b);
    return Object.fromEntries([.1, .5, .9].map(q => {
      const index = q * (count - 1), low = Math.floor(index);
      return [`p${100 * q}`, values[low] + (values[Math.ceil(index)] - values[low]) * (index - low)];
    }));
  };
  return {
    probabilities: {
      homeWin: homeWin / count, awayWin: awayWin / count, tie: 0,
      homeCover: odds ? homeCover / count : null, awayCover: odds ? awayCover / count : null,
      spreadPush: odds ? (count - homeCover - awayCover) / count : null,
      over: odds ? over / count : null, under: odds ? under / count : null,
      totalPush: odds ? (count - over - under) / count : null,
      homeBlowout: homeBlowout / count, awayBlowout: awayBlowout / count,
    },
    percentiles: {
      homeScore: quantiles(homeScores), awayScore: quantiles(awayScores),
      margin: quantiles(margins), total: quantiles(totals),
    },
  };
}

function shiftedSamples(samples, homeShift, awayShift, seed) {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const round = value => {
    const lower = Math.max(0, Math.floor(value));
    return lower + Number(random() < value - lower);
  };
  return samples.map(([home, away]) => {
    const latentHome = home + homeShift, latentAway = away + awayShift;
    const roundedHome = round(latentHome), roundedAway = round(latentAway);
    const exactTieWinnerIsHome = random() < .5;
    if (roundedHome !== roundedAway) return [roundedHome, roundedAway];
    const homeLeads = latentHome === latentAway ? exactTieWinnerIsHome : latentHome > latentAway;
    return homeLeads ? [roundedHome + 1, roundedAway] : [roundedHome, roundedAway + 1];
  });
}

export function buildV3(game, v2, weight, odds = game.odds) {
  if (!Number.isFinite(weight) || weight < 0 || weight > 1
      || v2?.status !== 'experimental' || v2.id !== game.id || v2.date !== game.date
      || v2.homeCode !== game.home.code || v2.awayCode !== game.away.code
      || !Number.isFinite(v2.homeScore) || !Number.isFinite(v2.awayScore)
      || !Array.isArray(v2.samples) || !v2.samples.length
      || v2.samples.some(row => !Array.isArray(row) || row.length !== 2
        || row.some(score => !Number.isSafeInteger(score) || score < 0) || row[0] === row[1])) return null;

  const currentOdds = usableMarketOdds(game, odds) ? odds : null;
  if (weight > 0 && !currentOdds) return null;
  const savedWeight = game.v1.kind === 'market_blend' ? SAVED_MARKET_WEIGHT : 0;
  const savedMarket = savedWeight ? marketScores(game.odds) : [0, 0];
  if (!savedMarket) return null;
  const market = currentOdds ? marketScores(currentOdds) : [0, 0];
  if (savedWeight && weight === savedWeight && market.every((score, i) => score === savedMarket[i])
      && v2.probabilities && v2.percentiles) return v2;

  const blend = (score, side) => {
    const independent = (score - savedWeight * savedMarket[side]) / (1 - savedWeight);
    return (1 - weight) * independent + weight * market[side];
  };
  const homeScore = blend(v2.homeScore, 0), awayScore = blend(v2.awayScore, 1);
  const samples = shiftedSamples(v2.samples, homeScore - v2.homeScore, awayScore - v2.awayScore, v2.simulation.seed);
  return {
    ...v2,
    homeScore, awayScore, margin: homeScore - awayScore, total: homeScore + awayScore,
    samples, ...summarize(samples, currentOdds),
    simulation: {
      ...v2.simulation, independentAdjustmentWeight: 1 - weight,
      method: 'Shift paired V2 score errors to the blended center with seeded stochastic rounding and one-point tie settlement',
    },
    comparison: {
      ...v2.comparison, homeDelta: homeScore - v2.comparison.v1HomeScore,
      awayDelta: awayScore - v2.comparison.v1AwayScore,
    },
    warnings: v2.warnings?.filter(warning => !warning.startsWith('Only the independent component is adjusted;')),
  };
}

function quotedLine(quote, prefix = '') {
  const line = String(quote?.line ?? '').trim();
  const text = prefix && line[0]?.toLowerCase() === prefix ? line.slice(1) : line;
  return /^[+-]?\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
}

function matchingTeams(competition, game) {
  if (!Array.isArray(competition.competitors)) return false;
  return ['home', 'away'].every(side => {
    const code = competition.competitors.find(team => team?.homeAway === side)?.team?.abbreviation;
    return code && (TEAM_ALIASES.get(code) ?? code) === game[side]?.code;
  });
}

export function oddsFor(game, event, receivedAt) {
  if (!isPregame(game, receivedAt) || !Array.isArray(event?.competitions)) return null;
  const competition = event.competitions.find(item => item?.id === game.id);
  const status = competition?.status?.type;
  if (!competition || Date.parse(competition.date) !== Date.parse(game.tip)
      || status?.name !== 'STATUS_SCHEDULED' || status.state !== 'pre' || status.completed !== false
      || !matchingTeams(competition, game) || !Array.isArray(competition.odds)) return null;

  const book = competition.odds.find(item => item?.provider?.id === '100');
  const homeSpread = quotedLine(book?.pointSpread?.home?.close);
  const awaySpread = quotedLine(book?.pointSpread?.away?.close);
  const total = quotedLine(book?.total?.over?.close, 'o');
  const underTotal = quotedLine(book?.total?.under?.close, 'u');
  const american = quote => Number(quote?.close?.odds);
  const prices = {
    homeMoneyline: american(book?.moneyline?.home), awayMoneyline: american(book?.moneyline?.away),
    homeSpreadPrice: american(book?.pointSpread?.home), awaySpreadPrice: american(book?.pointSpread?.away),
    overPrice: american(book?.total?.over), underPrice: american(book?.total?.under),
  };
  if (!marketScores({homeSpread, total}) || homeSpread !== -awaySpread || total !== underTotal
      || Object.values(prices).some(price => !Number.isSafeInteger(price) || Math.abs(price) < 100)) return null;

  return {
    book: 'DraftKings', source: 'ESPN NBA scoreboard · book update time unknown',
    updatedAt: null, status: 'snapshot; exact book update time unavailable',
    fetchedAt: new Date(receivedAt).toISOString(),
    gameId: game.id, date: game.date, tip: game.tip, homeCode: game.home.code, awayCode: game.away.code,
    homeSpread, total, ...prices,
  };
}

export async function fetchSlateOdds(games) {
  const requestedAt = Date.now();
  const slates = new Map();
  for (const game of games) {
    if (!game?.id || !/^\d{4}-\d{2}-\d{2}$/.test(game.date) || !isPregame(game, requestedAt)) continue;
    if (!slates.has(game.date)) slates.set(game.date, []);
    slates.get(game.date).push(game);
  }
  const entries = await Promise.all(Array.from(slates, async ([date, slate]) => {
    const {games} = await boardData('sportsbook', date, 'POST');
    return slate.flatMap(game => usableMarketOdds(game, games[game.id]) ? [[game.id, games[game.id]]] : []);
  }));
  return Object.fromEntries(entries.flat());
}
