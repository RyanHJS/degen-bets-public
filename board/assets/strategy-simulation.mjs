import {decimalOdds} from './risk.mjs';
import {compareStrategies, objectives} from './strategy-model.mjs?v=20261230-upside';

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
const results = byId('results');
const scenarioRows = byId('scenarios');
const scenarioDetail = byId('scenario-detail');
const desktopDetail = byId('desktop-detail');
const mobileDetail = byId('mobile-detail');
const comparisonHeading = byId('comparison-heading');
const narrow = matchMedia('(max-width: 800px)');
const params = new URLSearchParams(location.search);
const markets = ['moneyline', 'spread'];
const refreshed = new Map();
const marketModel = import('./v3.mjs').catch(() => null);
let snapshot;
let v2Games = new Map();
let v3;
let marketOdds = {};
let marketSources = {};
let scenarios = [];
let selectedScenarioId;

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

function ticketMarkup(legs, {stakeCents, returnCents}, importedTicket) {
  const picks = legs.map(leg => {
    const selection = leg.market === 'spread' ? `spread ${signed(leg.line)}` : 'moneyline';
    const captured = Number.isFinite(Date.parse(leg.capturedAt)) ? `Captured ${stamp(leg.capturedAt)}` : '';
    const update = Number.isFinite(Date.parse(leg.updatedAt)) ? `Book update ${stamp(leg.updatedAt)}` : 'Book update time unknown';
    const provenance = [importedTicket ? 'Imported from Price Lab' : '', leg.book].filter(Boolean).join(' · ');
    const source = /^https:\/\//i.test(leg.source ?? '')
      ? `<a href="${escape(leg.source)}" target="_blank" rel="noopener noreferrer">Quote source</a>`
      : escape(leg.source);
    return `<li><div class="strategy-pick"><strong>${escape(leg.team)} ${escape(selection)}</strong>
      <span>${leg.decimal.toFixed(3)} decimal</span></div>
      <small>${escape(leg.matchup)}</small>
      <small>${escape(provenance)}${source ? ` · ${source}` : ''}</small>
      ${captured ? `<small>${escape(captured)} · ${escape(update)}</small>` : ''}</li>`;
  }).join('');
  return `<li class="strategy-ticket">
    <strong>${legs.length === 1 ? 'Single' : `${legs.length}-leg parlay`}</strong><ul>${picks}</ul>
    <dl class="strategy-ticket-values">
      <div><dt>Stake</dt><dd>${money(stakeCents / 100)}</dd></div>
      <div><dt>Win return incl. stake</dt><dd>${money(returnCents / 100)}</dd></div>
      <div><dt>Net profit if won</dt><dd>${money((returnCents - stakeCents) / 100)}</dd></div>
    </dl></li>`;
}

function upsideMarkup({drawCount, profitThresholds, best, fullWin}) {
  const frequency = draws => `${rate(draws / drawCount * 100)}% · ${count(draws)} of ${count(drawCount)}`;
  return `<section class="strategy-upside">
    <h4>Profit targets</h4>
    <dl>${profitThresholds.map(({percent, netCents, draws}) => `<div>
      <dt><strong>${money(netCents / 100)} or more</strong> <small>(+${percent}% of stake)</small></dt>
      <dd>${frequency(draws)}</dd>
    </div>`).join('')}</dl>
    <dl class="strategy-best">
      <div><dt>Best simulated net</dt><dd>${money(best.netCents / 100)} <small>${frequency(best.draws)}</small></dd></div>
      <div><dt>Quoted net if every ticket wins</dt><dd>${money(fullWin.netCents / 100)}</dd></div>
    </dl>
  </section>`;
}

function comparisonRow({id, name, available, profitable, upside, tail, net}, index) {
  const label = `<span class="strategy-row-rank" aria-hidden="true">${index + 1}.</span> ${name}`;
  return available ? `<tr data-scenario="${id}">
    <th scope="row"><button type="button" data-select-scenario="${id}" aria-controls="scenario-detail" aria-pressed="false">${label}</button></th>
    <td class="strategy-profit">${rate(profitable)}%</td>
    <td>${money(upside)}</td><td>${money(tail)}</td><td>${money(net)}</td>
  </tr>` : `<tr data-scenario="${id}"><th scope="row">${name}</th>
    <td class="strategy-unavailable" colspan="4">Unavailable</td></tr>`;
}

function scenarioMarkup(scenario) {
  const {id, name, rule, tickets, profitable, flat, losing, fullWin} = scenario;
  const outcomes = [['Profitable', profitable, scenario.profitableDraws], ['Flat', flat, scenario.flatDraws],
    ['Losing', losing, scenario.losingDraws]];
  const amounts = [['Staked', scenario.staked], ['Idle cash', scenario.idle],
    ['Average payout', scenario.payout], ['Average net', scenario.net], ['Best 5% average net', scenario.upside], ['5th-percentile net', scenario.tail]];
  return `<article class="strategy-card" aria-labelledby="scenario-heading">
    <h3 id="scenario-heading">${name}</h3>
    <p>${rule}</p>
    ${tickets.length ? upsideMarkup(scenario) : '<p>No tickets. Every simulated slate broke even.</p>'}
    <div class="strategy-bar" aria-hidden="true">${outcomes.map(([, value]) => `<span style="width:${value}%"></span>`).join('')}</div>
    <dl class="strategy-frequency">${outcomes.map(([label, value, draws]) => `<div><dt>${label}</dt>
      <dd><strong>${count(draws)}</strong> <small>${rate(value)}%</small></dd>
    </div>`).join('')}</dl>
    <dl class="strategy-amounts">${amounts.map(([label, value]) => `<div><dt>${label}</dt><dd>${money(value)}</dd></div>`).join('')}</dl>
    ${tickets.length ? `<h4>Paper tickets</h4>
      <ol class="strategy-tickets">${tickets.map((ticket, index) => ticketMarkup(ticket, fullWin.tickets[index], id === 'price-ticket')).join('')}</ol>` : ''}
    <details><summary>Payout math and example</summary>${auditMarkup(scenario)}</details>
    </article>`;
}

function selectScenario(id) {
  const scenario = scenarios.find(item => item.id === id && item.available);
  if (!scenario) return;
  selectedScenarioId = id;
  for (const button of scenarioRows.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.selectScenario === id));
  }
  scenarioDetail.innerHTML = scenarioMarkup(scenario);
  desktopDetail.scrollTop = 0;
  mobileDetail.scrollTop = 0;
}

function syncDetailLayout() {
  const holder = narrow.matches ? mobileDetail : desktopDetail;
  if (scenarioDetail.parentElement !== holder) holder.append(scenarioDetail);
  if (!narrow.matches) {
    if (mobileDetail.open) mobileDetail.close();
    return;
  }
  const id = history.state?.strategyDetail;
  if (id && !results.hidden && scenarios.some(item => item.id === id && item.available)) {
    selectScenario(id);
    if (!mobileDetail.open) mobileDetail.showModal();
  } else if (mobileDetail.open) {
    mobileDetail.close();
    scenarioRows.querySelector('button[aria-pressed="true"]')?.focus({preventScroll: true});
  }
}

scenarioRows.addEventListener('click', event => {
  const button = event.target.closest('button[data-select-scenario]');
  if (!button) return;
  const id = button.dataset.selectScenario;
  if (narrow.matches) {
    history.pushState({...history.state, strategyDetail: id}, '');
    syncDetailLayout();
  } else {
    selectScenario(id);
  }
});
byId('close-detail').addEventListener('click', () => history.back());
mobileDetail.addEventListener('cancel', event => {
  event.preventDefault();
  history.back();
});
addEventListener('popstate', syncDetailLayout);
narrow.addEventListener('change', syncDetailLayout);
byId('back-to-settings').addEventListener('click', event => {
  event.preventDefault();
  date.focus({preventScroll: true});
  controls.scrollIntoView({behavior: 'instant', block: 'start'});
});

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
    sources.textContent = '0% market influence on scores. Ticket prices and their sources are listed in each strategy’s details.';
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
  results.hidden = true;
  if (mobileDetail.open) {
    mobileDetail.close();
    history.replaceState(null, '');
  }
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

function simulate(event) {
  event.preventDefault();
  if (!snapshot || !controls.checkValidity()) return;
  const status = byId('status');
  const slate = prepareSlate(injurySnapshot());
  const unit = byId('unit').valueAsNumber;
  const budget = byId('budget').valueAsNumber;
  const criterion = objective.value;
  const comparison = compareStrategies(slate, {unit, budget, objective: criterion, priceTicket: activeTicket()});
  const {issues, modeledGames} = comparison;
  scenarios = comparison.scenarios;
  const subtitle = modeledGames ? `${modeledGames} of ${slate.length} games modeled · 5,000 simulated slates` : 'No paired game draws available for this selection';
  status.textContent = 'Simulation complete.';
  byId('run-summary').textContent = `${date.value} · ${version.selectedOptions[0].textContent} · ${objectives[criterion].label} · ${subtitle}`;
  byId('criterion').textContent = objectives[criterion].rule;
  scenarioRows.innerHTML = scenarios.map(comparisonRow).join('');
  const selection = scenarios.find(scenario => scenario.id === selectedScenarioId && scenario.available) ?? scenarios[0];
  selectScenario(selection.id);
  byId('coverage').hidden = !issues.length;
  byId('coverage-label').textContent = `Incomplete input coverage · ${issues.length} ${issues.length === 1 ? 'note' : 'notes'}`;
  byId('issues').innerHTML = issues.map(issue => `<li>${escape(issue)}</li>`).join('');
  results.hidden = false;
  syncDetailLayout();
  comparisonHeading.focus({preventScroll: true});
  comparisonHeading.scrollIntoView({behavior: 'instant', block: 'start'});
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
