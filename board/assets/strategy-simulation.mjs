import {decimalOdds} from './risk.mjs';
import {compareStrategies, objectives} from './strategy-model.mjs?v=20261230-simulation';

const byId = id => document.getElementById(id);
const controls = byId('controls');
const refresh = byId('refresh');
const run = byId('run-simulation');
const date = byId('date');
const version = byId('version');
const objective = byId('objective');
const marketWeight = byId('market-weight');
const marketSource = byId('market-source');
const priceStatus = byId('price-status');
const params = new URLSearchParams(location.search);
const markets = ['moneyline', 'spread'];
const refreshed = new Map();
const marketModel = import('./v3.mjs').catch(() => null);
let snapshot;
let v2Games = new Map();
let v3;
let marketOdds = {};
let marketSources = {};

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const usd = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});
const money = value => usd.format(value);
const exactMoney = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 6,
}).format;
const count = new Intl.NumberFormat('en-US').format;
const rate = value => value.toFixed(2);
const signed = value => `${value > 0 ? '+' : ''}${value}`;
const stamp = value => new Date(value).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

function readSession(key) {
  try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
}

const imported = params.get('ticket') === 'price' ? readSession('degen-price-ticket') : null;
function activeTicket() {
  if (imported?.date !== date.value || imported?.version !== version.value) return null;
  if (!['home', 'away'].includes(imported.side) || !markets.includes(imported.market)
      || !Number.isFinite(imported.decimal) || imported.decimal <= 1
      || !Number.isFinite(imported.stake) || imported.stake < 0.01
      || (imported.market === 'spread' && !Number.isFinite(imported.line))) return null;
  return imported;
}

function injurySnapshot() {
  const injury = readSession(`degen-injury-${date.value}`);
  return version.value !== 'v1' && Array.isArray(injury?.v2) && injury.v2.length ? injury : null;
}

for (const [id, {label}] of Object.entries(objectives)) objective.add(new Option(label, id));
version.value = ['v2', 'v3'].includes(params.get('version')) ? params.get('version') : 'v1';
try {
  const storedOdds = JSON.parse(sessionStorage.getItem('degen-v3-odds'));
  if (storedOdds && typeof storedOdds === 'object' && !Array.isArray(storedOdds)) marketOdds = storedOdds;
  marketSources = JSON.parse(sessionStorage.getItem('degen-board-market-sources')) ?? {};
  const storedWeight = sessionStorage.getItem('degen-v3-weight');
  if (storedWeight !== null && Number(storedWeight) >= 0 && Number(storedWeight) <= 1) {
    marketWeight.value = String(Number(storedWeight) * 100);
  }
} catch {}

const theme = byId('theme-toggle');
function applyTheme(value) {
  document.documentElement.dataset.theme = value;
  theme.textContent = value === 'light' ? 'Dark mode' : 'Light mode';
  theme.setAttribute('aria-pressed', String(value === 'light'));
}
applyTheme(document.documentElement.dataset.theme ?? 'dark');
theme.addEventListener('click', () => {
  const value = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(value);
  try { localStorage.setItem('board-theme', value); } catch {}
});

function savedPrices(game, market, odds = game.odds) {
  const captured = Date.parse(odds?.fetchedAt);
  const tip = Date.parse(game.tip);
  if (!odds?.book || !Number.isFinite(captured) || !Number.isFinite(tip) || captured >= tip) return {};
  const prices = {};
  for (const side of ['home', 'away']) {
    const price = odds[market === 'moneyline' ? `${side}Moneyline` : `${side}SpreadPrice`];
    if (price == null || !Number.isFinite(Number(price)) || Math.abs(Number(price)) < 100) continue;
    const line = side === 'home' ? odds.homeSpread : -odds.homeSpread;
    if (market === 'spread' && !Number.isFinite(odds.homeSpread)) continue;
    prices[side] = {decimal: decimalOdds(price, 'american'), line: market === 'spread' ? line : null,
      book: odds.book, capturedAt: odds.fetchedAt, source: odds.source || 'Local games snapshot',
      updatedAt: odds.updatedAt};
  }
  return prices;
}

const slateGames = day => snapshot.games.filter(game => game.date === day);
const sourceFor = day => marketSources[day] ?? (slateGames(day).some(game => marketOdds[game.id]) ? 'refreshed' : 'saved');
function selectSource(day, source) {
  marketSources[day] = source;
  try { sessionStorage.setItem('degen-board-market-sources', JSON.stringify(marketSources)); } catch {}
}

function prepareSlate(injury) {
  const weight = marketWeight.valueAsNumber / 100;
  const predictions = new Map((injury?.v2 ?? []).filter(game => game?.date === date.value)
    .map(game => [game.id, game]));
  return slateGames(date.value).map(game => {
    const matches = prediction => prediction?.date === game.date
      && prediction.homeCode === game.home.code && prediction.awayCode === game.away.code;
    const adjusted = predictions.get(game.id);
    const v2 = matches(adjusted) ? adjusted : v2Games.get(game.id);
    if (version.value === 'v3') {
      const fresh = marketOdds[game.id];
      const quote = sourceFor(date.value) === 'saved' ? game.odds
        : v3?.usableMarketOdds(game, fresh) ? fresh : null;
      const forecast = matches(v2) ? v3?.buildV3(game, v2, weight, quote ?? null) : null;
      return {...game, samples: forecast?.samples, marketInput: forecast && weight > 0 ? quote : null,
        prices: Object.fromEntries(markets.map(market => [market, savedPrices(game, market, quote)]))};
    }
    const samples = version.value === 'v1' ? game.v1?.samples : matches(v2) ? v2.samples : null;
    const prices = Object.fromEntries(markets.map(market => [
      market, refreshed.get(game.id)?.[market] ?? savedPrices(game, market),
    ]));
    return {...game, samples, prices};
  });
}

function ticketMarkup(legs, unit) {
  const picks = legs.map(leg => {
    const selection = leg.market === 'spread' ? `spread ${signed(leg.line)}` : 'moneyline';
    if (!leg.capturedAt) return `<li><strong>${escape(leg.team)} ${escape(selection)} · ${leg.decimal.toFixed(3)}</strong>
      <span>${escape(leg.matchup)} · Imported from Price Lab</span></li>`;
    const update = Number.isFinite(Date.parse(leg.updatedAt)) ? `Book update ${stamp(leg.updatedAt)}` : 'Book update time unknown';
    return `<li><strong>${escape(leg.team)} ${escape(selection)} · ${leg.decimal.toFixed(3)}</strong>
      <span>${escape(leg.matchup)} · ${escape(leg.book)} · captured ${escape(stamp(leg.capturedAt))}</span>
      <span>${escape(leg.source)} · ${escape(update)}</span></li>`;
  }).join('');
  return `<li><strong>${money(unit)} · ${legs.length === 1 ? 'Single' : `${legs.length}-leg parlay`}</strong><ul>${picks}</ul></li>`;
}

function scenarioMarkup(scenario, unit, rank) {
  const {id, name, rule, available, tickets, profitable, flat, losing} = scenario;
  const outcomes = [['Profitable', profitable, scenario.profitableDraws], ['Flat', flat, scenario.flatDraws],
    ['Losing', losing, scenario.losingDraws]];
  const amounts = [['Staked', scenario.staked], ['Idle cash', scenario.idle], ['Avg. payout', scenario.payout],
    ['Avg. net', scenario.net], ['5th-percentile net', scenario.tail], ['Best 5% avg. net', scenario.upside]];
  return `<article class="panel strategy-card" data-scenario="${id}">
    <h3>${available ? `<span class="strategy-rank">${rank}</span>` : ''}${name}</h3>
    <p>${rule}</p>
    ${available ? `<div class="strategy-bar" aria-hidden="true">${outcomes.map(([, value]) => `<span style="width:${value}%"></span>`).join('')}</div>
    <dl class="strategy-frequency">${outcomes.map(([label, value, draws]) => `<div><dt>${label}</dt>
      <dd><span class="sr-only">${count(draws)} of ${count(scenario.drawCount)} (${rate(value)}%)</span>
        <span aria-hidden="true"><strong data-count="${draws}">${count(draws)}</strong> of ${count(scenario.drawCount)} <small>(${rate(value)}%)</small></span></dd>
    </div>`).join('')}</dl>
    <dl class="strategy-amounts">${amounts.map(([label, value]) => `<div><dt>${label}</dt><dd>${money(value)}</dd></div>`).join('')}</dl>
    <details><summary>Payout math and example</summary>
      ${auditMarkup(scenario)}
      ${tickets.length ? `<h4>Paper tickets and quote sources</h4>
        <ol class="strategy-tickets">${tickets.map(ticket => ticketMarkup(ticket, id === 'price-ticket' ? scenario.staked : unit)).join('')}</ol>` : ''}
    </details>
    ` : '<p class="strategy-unavailable">Unavailable with the current prices, forecast coverage or budget.</p>'}
    </article>`;
}

function auditMarkup({drawCount, totalPayoutCents, payout, staked, net, losingDraws, losing, example, tickets}) {
  const examplePayout = example.payoutCents / 100;
  return `<div class="strategy-audit">
    <p>Total payout ÷ draws = average payout<br>
      <strong>${money(totalPayoutCents / 100)} ÷ ${count(drawCount)} = ${exactMoney(payout)}</strong></p>
    <p>Average payout − actual stake = average net<br>
      <strong>${exactMoney(payout)} − ${money(staked)} = ${exactMoney(net)}</strong></p>
    <p>${count(losingDraws)} of ${count(drawCount)} draws lost money (${rate(losing)}%).</p>
    <h4>Example from draw 1</h4>
    <p>${money(examplePayout)} paid back − ${money(staked)} staked = ${money(examplePayout - staked)} net.</p>
    ${example.tickets.length ? `<ol>${example.tickets.map((ticket, index) =>
      `<li><strong>Ticket ${index + 1} paid ${money(ticket.payoutCents / 100)}</strong>
        <ul>${ticket.legs.map(({scores: [home, away], result}, legIndex) => {
          const leg = tickets[index][legIndex];
          const selection = leg.market === 'spread' ? `spread ${signed(leg.line)}` : 'moneyline';
          return `<li>${escape(leg.team)} ${escape(selection)} · ${result} · ${escape(leg.matchup)} ${away}–${home} (away–home)</li>`;
        }).join('')}</ul></li>`).join('')}</ol>` : '<p>No tickets were placed.</p>'}
  </div>`;
}

function syncNavigation() {
  for (const link of document.querySelectorAll('.lab-nav a')) {
    const url = new URL(link.getAttribute('href'), location.href);
    url.searchParams.set('date', date.value);
    url.searchParams.set('version', version.value);
    const path = link.hasAttribute('aria-current') ? 'strategy.html' : './';
    link.setAttribute('href', `${path}${url.search}${url.hash}`);
  }
}

function renderMarketSources(slate) {
  const active = version.value === 'v3';
  byId('market-controls').hidden = !active;
  byId('market-weight-value').value = `${marketWeight.value}%`;
  if (!active) return;
  marketSource.value = sourceFor(date.value);
  const sources = byId('market-sources');
  if (!v3?.buildV3) {
    sources.textContent = 'V3 model unavailable.';
  } else if (marketWeight.valueAsNumber === 0) {
    sources.textContent = '0% market influence on scores. Ticket prices and their sources are listed in each payout audit.';
  } else {
    const inputs = slate.filter(game => game.marketInput);
    const missing = inputs.length < slate.length;
    sources.innerHTML = `<p>${inputs.length} of ${slate.length} games have a usable V3 market input.${
      missing ? ' Games without matching V2 draws and a fresh pregame spread and total are excluded.' : ''
    }</p>${inputs.length ? `<ul>${inputs.map(({away, home, marketInput: odds}) =>
      `<li>${escape(away.code)} at ${escape(home.code)} · home spread ${escape(signed(odds.homeSpread))} · total ${escape(odds.total)} · ${escape(odds.book)} · ${escape(odds.source || 'Local games snapshot')} · captured ${escape(stamp(odds.fetchedAt))}</li>`
    ).join('')}</ul>` : ''}`;
  }
}

function showSettings() {
  if (!snapshot) return;
  byId('results').hidden = true;
  const ticket = activeTicket();
  const game = ticket && slateGames(date.value).find(game => game.id === ticket.gameId);
  byId('imported-ticket').hidden = params.get('ticket') !== 'price';
  byId('ticket-summary').textContent = game
    ? `${game[ticket.side].code} ${ticket.market === 'spread' ? `spread ${signed(ticket.line)}` : 'moneyline'} · decimal ${ticket.decimal} · ${money(ticket.stake)} stake`
    : 'No imported ticket for this slate and forecast. Return to Price Lab to send a ticket.';
  const injury = injurySnapshot();
  byId('injury-source').hidden = !injury;
  byId('injury-source').textContent = injury
    ? `Injury-adjusted forecasts · ${injury.source?.url ?? (injury.source || 'Session refresh')}${Number.isFinite(Date.parse(injury.asOf)) ? ` · ${stamp(injury.source?.reportedAt ?? injury.asOf)}` : ''}`
    : '';
  renderMarketSources(prepareSlate(injury));
  run.disabled = !controls.checkValidity();
  byId('status').textContent = run.disabled
    ? 'Enter a positive unit and a nonnegative budget in whole cents.'
    : 'Run the simulation to compare these settings.';
}

function animateCounts() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const counters = [...byId('scenarios').querySelectorAll('[data-count]')];
  const start = performance.now();
  function frame(now) {
    if (!counters[0]?.isConnected || byId('results').hidden) return;
    const progress = Math.min(1, Math.max(0, (now - start) / 420));
    for (const counter of counters) {
      counter.textContent = count(Math.round(Number(counter.dataset.count) * (1 - (1 - progress) ** 3)));
    }
    if (progress < 1) requestAnimationFrame(frame);
  }
  frame(start);
}

function simulate(event) {
  event.preventDefault();
  if (!snapshot || !controls.checkValidity()) return;
  const status = byId('status');
  const slate = prepareSlate(injurySnapshot());
  const unit = byId('unit').valueAsNumber;
  const budget = byId('budget').valueAsNumber;
  const criterion = objective.value;
  const {scenarios, issues, modeledGames} = compareStrategies(slate, {unit, budget, objective: criterion, priceTicket: activeTicket()});
  const subtitle = modeledGames ? `${modeledGames} of ${slate.length} games modeled · 5,000 simulated slates` : 'No paired game draws available for this selection';
  status.textContent = `${date.value} · ${version.selectedOptions[0].textContent} · ${subtitle}`;
  const leader = scenarios[0];
  byId('leader').textContent = leader.name;
  byId('criterion').textContent = objectives[criterion].rule;
  byId('leader-risk').textContent = leader.staked
    ? `Lost money on ${count(leader.losingDraws)} of ${count(leader.drawCount)} days (${rate(leader.losing)}%). Average net ${money(leader.net)}. 5th-percentile net ${money(leader.tail)}.`
    : 'The budget stayed idle. All 5,000 simulated days finished flat.';
  const active = leader.id === 'no-bet'
    ? scenarios.find(scenario => scenario.available && scenario.staked > 0) : null;
  byId('active').hidden = !active;
  byId('active').textContent = active ? `Best active scenario · ${active.name} · ${rate(active.losing)}% losing days.` : '';
  byId('scenarios').innerHTML = scenarios.map((scenario, index) => scenarioMarkup(scenario, unit, index + 1)).join('');
  byId('coverage').hidden = !issues.length;
  byId('coverage-label').textContent = `Incomplete input coverage · ${issues.length} ${issues.length === 1 ? 'note' : 'notes'}`;
  byId('issues').innerHTML = issues.map(issue => `<li>${escape(issue)}</li>`).join('');
  byId('results').hidden = false;
  animateCounts();
}

controls.addEventListener('submit', simulate);
controls.addEventListener('input', event => {
  if ([date, version].includes(event.target) && snapshot) {
    const url = new URL(location.href);
    url.searchParams.set('date', date.value);
    url.searchParams.set('version', version.value);
    history.replaceState(null, '', url);
    syncNavigation();
    priceStatus.textContent = '';
  }
  showSettings();
});
marketWeight.addEventListener('input', () => {
  try { sessionStorage.setItem('degen-v3-weight', String(marketWeight.valueAsNumber / 100)); } catch {}
  showSettings();
});
marketSource.addEventListener('change', () => {
  selectSource(date.value, marketSource.value);
  priceStatus.textContent = '';
  showSettings();
});

function fetchSlatePrices(games) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./strategy-quotes.mjs', import.meta.url), {type: 'module'});
    worker.onmessage = event => {
      worker.terminate();
      resolve(event.data);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('The quote worker could not load.'));
    };
    worker.postMessage(games.map(({id, date, tip, home, away}) => ({id, date, tip, home, away})));
  });
}

refresh.addEventListener('click', async () => {
  const day = date.value;
  const forecastVersion = version.value;
  const stillSelected = () => day === date.value && forecastVersion === version.value;
  refresh.disabled = true;
  priceStatus.textContent = forecastVersion === 'v3' ? 'Checking DraftKings prices, spread and total through the local ESPN helper…'
    : 'Checking DraftKings moneylines and spreads through the local ESPN helper…';
  try {
    if (forecastVersion === 'v3') {
      if (!v3?.fetchSlateOdds) throw new Error('V3 price refresh is unavailable.');
      const prices = await v3.fetchSlateOdds(slateGames(day));
      for (const game of slateGames(day)) delete marketOdds[game.id];
      Object.assign(marketOdds, prices);
      selectSource(day, 'refreshed');
      try { sessionStorage.setItem('degen-v3-odds', JSON.stringify(marketOdds)); } catch {}
      if (stillSelected()) {
        const updated = Object.keys(prices).length;
        priceStatus.textContent = updated ? `Refreshed V3 market odds for ${updated} games.` : 'No fresh pregame V3 market odds returned.';
      }
      showSettings();
      return;
    }
    const {games, failures} = await fetchSlatePrices(slateGames(day));
    for (const [id, prices] of games) refreshed.set(id, {...refreshed.get(id), ...prices});
    if (stillSelected()) {
      const count = games.reduce((total, [, prices]) => total + Object.values(prices)
        .reduce((sum, sides) => sum + Object.keys(sides).length, 0), 0);
      const failure = failures.length ? ` ${failures.length} sides unavailable. ${failures[0]} Previously captured markets remain usable where no fresh side arrived.` : '';
      priceStatus.textContent = `Refreshed ${count} prices.${failure}`;
    }
    showSettings();
  } catch (error) {
    if (stillSelected()) priceStatus.textContent = error.message;
  } finally {
    refresh.disabled = false;
  }
});

async function readSnapshot(path) {
  const response = await fetch(path, {cache: 'no-store'});
  if (!response.ok) throw new Error('Snapshot unavailable.');
  const data = await response.json();
  if (!Array.isArray(data.games)) throw new Error('Snapshot game collection unavailable.');
  return data;
}

try {
  const [base, experimental] = await Promise.all([
    readSnapshot('data/games.json'),
    readSnapshot('data/v2.json').catch(() => null),
  ]);
  const dates = [...new Set(base.games.map(game => game.date))].sort();
  if (!dates.length) throw new Error('No slate in snapshot.');
  if (params.has('date') && !dates.includes(params.get('date'))) dates.push(params.get('date'));
  for (const day of dates) date.add(new Option(day, day));
  date.value = params.get('date') ?? (dates.includes('2026-12-30') ? '2026-12-30' : dates[0]);
  v2Games = new Map((experimental?.games ?? []).map(game => [game.id, game]));
  v3 = await marketModel;
  snapshot = base;
  date.disabled = false;
  refresh.disabled = false;
  syncNavigation();
  showSettings();
} catch {
  byId('status').textContent = 'Local forecasts unavailable. Generate board/data/games.json and board/data/v2.json to compare strategies.';
}
