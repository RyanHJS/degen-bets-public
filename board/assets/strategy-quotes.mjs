import {fetchQuote} from './quote.mjs';

const request = globalThis.fetch.bind(globalThis);
const scoreboards = new Map();
globalThis.fetch = async (url, options) => {
  const key = String(url);
  if (!scoreboards.has(key)) scoreboards.set(key, request(url, options));
  return (await scoreboards.get(key)).clone();
};

self.onmessage = async ({data: games}) => {
  const failures = [];
  const results = await Promise.all(games.map(async game => {
    const prices = {};
    await Promise.all(['moneyline', 'spread'].flatMap(market => ['home', 'away'].map(async side => {
      try {
        const quote = await fetchQuote({game, market, side});
        (prices[market] ??= {})[side] = quote;
      } catch (error) {
        failures.push(error.message.replace(/ Enter a quote manually\.| or enter a quote manually\./, '.').replace('..', '.'));
      }
    })));
    return [game.id, prices];
  }));
  self.postMessage({games: results, failures});
};
