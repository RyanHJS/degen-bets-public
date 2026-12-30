import {boardData} from './public-data.mjs';
import {usableMarketOdds} from './v3.mjs';

const selections = {
  moneyline: {home: 'homeMoneyline', away: 'awayMoneyline'},
  spread: {home: 'homeSpreadPrice', away: 'awaySpreadPrice'},
  total: {over: 'overPrice', under: 'underPrice'},
};

export async function fetchQuote({game, market, side}) {
  const selection = selections[market]?.[side];
  if (!selection) throw new Error('Choose a valid market and side.');
  if (!game?.id || !Number.isFinite(Date.parse(game.tip))) throw new Error('Select a scheduled game.');
  if (Date.now() >= Date.parse(game.tip)) throw new Error('Scheduled tip has passed.');
  const {games} = await boardData('sportsbook', game.date, 'POST');
  const quote = games[game.id];
  const american = quote?.[selection];
  if (!usableMarketOdds(game, quote) || !Number.isSafeInteger(american) || Math.abs(american) < 100) {
    throw new Error('No matching DraftKings price. Enter a quote manually.');
  }
  const line = market === 'spread' ? (side === 'home' ? quote.homeSpread : -quote.homeSpread)
    : market === 'total' ? quote.total : null;
  return {
    book: quote.book, decimal: american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american),
    line, capturedAt: quote.fetchedAt, source: quote.source,
  };
}
