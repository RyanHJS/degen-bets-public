import {boardData} from './public-data.mjs';
import {fetchQuote} from './quote.mjs';
import {decimalOdds,evaluateBet,evaluateParlay} from './risk.mjs';
const $ = selector => document.querySelector(selector);
const priceForm = $('#price-form');
const stakeInput = $('#price-stake');
const readStake = () => stakeInput.validity.valid ? stakeInput.valueAsNumber : null;
const fetchButton = $('#fetch-quote');
const fetchStatus = $('#fetch-status');
const priceTicket = $('#price-ticket');
let fetchedQuote = null;
let quoteRequest = null;
const versions = {
  v1: 'V1 uses historical scores with 25% market weight when the saved spread and total are available.',
  v2: 'V2 adds player availability, expected minutes and rest to the score forecast.',
  v3: 'V3 blends V2’s market-independent scores with the selected DraftKings spread and total. At 0% the center is all V2 independent; at 100% it is all market.',
};
const params = new URLSearchParams(location.search);
const spreadWeight = 0.5;
const spreadMinimum = 3;
const dates = [...document.querySelectorAll('[data-date]')].map(button => button.dataset.date);
const picksPreset = $('#picks-preset');
if (params.get('preset') === 'spread') picksPreset.value = 'spread';
const readSession = key => {
  try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
};
const saveSession = (key, value) => {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch {}
};
const savedWeight = readSession('degen-v3-weight');
const refreshedOdds = readSession('degen-v3-odds');
const savedSources = readSession('degen-board-market-sources');
const state = {
  data: null, v2: null, v3: null, picksSchedule: null, date: dates.includes(params.get('date')) ? params.get('date') : dates[0],
  gameId: null, version: Object.hasOwn(versions, params.get('version')) ? params.get('version') : 'v1',
  chart: 'margin', compareSide: 'home', legs: [], quote: null,
  weight: Number.isFinite(savedWeight) && savedWeight >= 0 && savedWeight <= 1 ? savedWeight : .25,
  refreshedOdds: refreshedOdds && typeof refreshedOdds === 'object' ? refreshedOdds : {},
  sources: new Map(dates.filter(date => ['saved', 'refreshed'].includes(savedSources?.[date]))
    .map(date => [date, savedSources[date]])),
  refresh: null, refreshStatus: new Map(), v3Models: new Map(),
  spreadSlates: new Map(),
  injuries: new Map(dates.map(date=>[date, readSession(`degen-injury-${date}`)])),
  injuryRequests: new Set(), injuryErrors: new Set(),
};
const colors = {NOP:'#c7a46c',DET:'#e67c80',WAS:'#91abce',TOR:'#dc8f9a',BOS:'#6bc09a',CHI:'#df8998',PHI:'#84a9dd',PHX:'#d3a1dc',NYK:'#ecad75',UTA:'#b8a2df',HOU:'#e68d8d',GSW:'#e9c966',SAS:'#b7bfc7',CHA:'#77c5bc',MIL:'#94b78c',ATL:'#e69482',LAC:'#a7bbdd',CLE:'#d4a279',ORL:'#8db6e1',IND:'#e7cc79',DEN:'#a5bfd4',MIN:'#95b7c6',BKN:'#b9c1bc',SAC:'#c4a2e5',LAL:'#d9b576',MIA:'#ee9b9a',OKC:'#e6ba8d'};
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const num = (value, digits=1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
const pct = (value, digits=1) => Number.isFinite(value) ? `${(value*100).toFixed(digits)}%` : '—';
const signed = value => Number.isFinite(value) ? `${value>0?'+':''}${num(value)}` : '—';
const netDollars = (amount, digits=2) => `${amount < 0 ? '−' : amount > 0 ? '+' : ''}$${num(Math.abs(amount), digits)}`;
const needsVerification = risk => Math.abs(risk.ev) >= 0.5;
const verificationNote = 'Verify the price and model inputs. This unusually large estimate is sensitive to both.';
const stamp = value => value ? new Date(value).toLocaleString('en-CA', {timeZone:'America/Vancouver',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}) : 'Update time unknown';
const tipTime = value => new Date(value).toLocaleTimeString('en-CA',{timeZone:'America/Vancouver',hour:'numeric',minute:'2-digit'});
const teamMark = team => `<span class="team-mark" style="--team-color:${colors[team.code]||'#b5bea8'}">${esc(team.code)}</span>`;
const slateGames = date => state.data?.games.filter(game => game.date === date) ?? [];
const marketSource = date => state.sources.get(date) ??
  (slateGames(date).some(game => state.refreshedOdds[game.id]) ? 'refreshed' : 'saved');
function selectMarketSource(date, source) {
  state.sources.set(date, source);
  saveSession('degen-board-market-sources', Object.fromEntries(state.sources));
}
function refreshedQuote(game) {
  if (!game || marketSource(game.date) !== 'refreshed') return null;
  const quote = state.refreshedOdds[game.id];
  return state.v3?.usableMarketOdds(game, quote) ? quote : null;
}
const oddsFor = (game, version=state.version) => {
  if (version !== 'v3') return game?.odds;
  return refreshedQuote(game) ??
    (game && state.v3?.usableMarketOdds(game, game.odds) ? game.odds : null);
};
const hasMarket = game => Boolean(oddsFor(game)?.book);
const hasMarketLines = odds => Number.isFinite(odds?.homeSpread) && Number.isFinite(odds?.total);
const marketName = (game, version=state.version) => {
  if (version !== 'v3' || marketSource(game.date) !== 'refreshed') return 'Saved snapshot';
  return refreshedQuote(game) ? 'Refreshed quote' : 'Saved snapshot (fallback)';
};
const v3Unavailable = game => {
  if (!state.v3) return 'V3 model is unavailable. Use V1 or V2 and try reloading the board.';
  if (!v2For(game)) return 'V3 needs a V2 forecast for this matchup. Use V1.';
  if (state.weight > 0 && !oddsFor(game)) {
    if (Date.parse(game.tip) <= Date.now() || (game.status && game.status !== 'STATUS_SCHEDULED')) {
      return 'This matchup is past its pregame window. Use V1 or V2 to view a saved forecast.';
    }
    return 'No usable pregame spread and total for this matchup. Refresh DraftKings quotes or set market influence to 0%.';
  }
  return 'V3 could not use the saved model inputs for this matchup. Use V1 or V2.';
};
const currentGame = () => state.data?.games.find(game => game.id===state.gameId);
const v2Entry = game => {
  const refreshed=state.injuries.get(game?.date)?.v2;
  return (Array.isArray(refreshed) ? refreshed.find(item=>item?.id===game.id) : null)
    ?? state.v2?.games.find(item=>item.id===game?.id);
};
const v2For = game => {const item=v2Entry(game);return item?.samples?.length&&item.teams?.home&&item.teams?.away?item:null;};
const effectiveVersion = game => state.version==='v2' && !v2For(game) ? 'v1' : state.version;
function modelFor(game) {
  if (!game) return null;
  if (state.version === 'v3') return v3For(game);
  return effectiveVersion(game) === 'v2' ? v2For(game) : game.v1;
}
function v3For(game) {
  if (!state.v3Models.has(game.id)) {
    const odds = oddsFor(game, 'v3'), v2 = v2For(game);
    const model = v2 && (state.weight === 0 || hasMarketLines(odds))
      ? state.v3?.buildV3(game, v2, state.weight, odds ?? null) : null;
    state.v3Models.set(game.id, model ?? null);
  }
  return state.v3Models.get(game.id);
}
const versionLabel = game => {
  if (state.version === 'v3') return modelFor(game) ? `V3 · ${pct(state.weight, 0)} market` : 'V3 unavailable';
  return effectiveVersion(game)==='v2' ? 'V2 experimental' : state.version==='v2' ? 'V1 fallback' : 'V1 frozen';
};
const coverageIncomplete = game => {
  const v2=v2For(game);
  return !v2 || ['home','away'].some(side=>v2.teams[side].coverage.officialReport!=='submitted');
};
const modelLabel = game => game.v1.kind==='market_blend' ? '75/25 market blend' : 'History only';

function render() {
  if (!state.data) return;
  state.v3Models.clear();
  $('#strategy-link').setAttribute('href', `strategy.html?date=${state.date}&version=${state.version}`);
  const games = slateGames(state.date);
  if (!games.some(game=>game.id===state.gameId)) state.gameId=games[0]?.id;
  const day = state.date === '2026-12-30' ? 'Wednesday, December 30' : 'Thursday, December 31';
  $('#date-label').textContent = `${day} · ${games.length} games`;
  document.querySelectorAll('[data-date]').forEach(button=>{button.classList.toggle('selected',button.dataset.date===state.date);button.setAttribute('aria-pressed',String(button.dataset.date===state.date));});
  $('#game-list').innerHTML=games.map(renderGameCard).join('') || '<p class="empty-state">No games in this saved date.</p>';
  const game=currentGame();
  const model = modelFor(game);
  if (model && $('#price-result').classList.contains('forecast-unavailable')) clearQuote();
  fetchButton.disabled = !model || Boolean(quoteRequest);
  $('#price-form button[type=submit]').disabled = !model;
  document.querySelectorAll('[data-version]').forEach(button=>{
    button.classList.toggle('selected',button.dataset.version===state.version);
    button.setAttribute('aria-pressed',String(button.dataset.version===state.version));
    button.disabled=button.dataset.version==='v2'&&!games.some(v2For);
  });
  renderInjuryStatus();
  $('#version-description').textContent = versions[state.version];
  $('#v3-controls').hidden = state.version !== 'v3';
  $('#market-weight').value = state.weight * 100;
  $('#weight-value').textContent = pct(state.weight, 0);
  $('#market-source').value = marketSource(state.date);
  $('#refresh-draftkings').disabled = Boolean(state.refresh) || !games.length || !state.v3?.fetchSlateOdds;
  const withLines = games.filter(item => hasMarketLines(oddsFor(item))).length;
  const refreshedCount = state.version === 'v3' ? games.filter(refreshedQuote).length : 0;
  const savedCount = withLines - refreshedCount;
  const details = state.refreshStatus.get(state.date);
  $('#draftkings-status').textContent = [
    details || (!state.v3 ? 'V3 model and DraftKings refresh are unavailable.' : ''),
    state.version === 'v3'
      ? `${refreshedCount} refreshed and ${savedCount} saved matchups with usable market lines out of ${games.length}.`
      : `${withLines} of ${games.length} games have saved spread and total lines.`,
  ].filter(Boolean).join(' ');
  renderPicks(games);
  renderShortlist(games);
  renderSavedStake(game);
  if (!game) return;
  renderMatchup(game);
  if (model) renderChart(game);
  renderRotations(game);
  renderDecision(game);
  $('#price-game').innerHTML=state.data.games.map(item=>`<option value="${esc(item.id)}" ${item.id===state.gameId?'selected':''}>${item.date.slice(5)} · ${esc(item.away.code)} at ${esc(item.home.code)}</option>`).join('');
  updateMarketOptions();
  renderPriceQuote();
  $('#source-copy').textContent=`Source: ESPN scoreboard, Draft Kings fallback. Captured ${stamp(state.data.asOf)}. Book update timestamps are unknown. Bet365 verified event quotes were unavailable.`;
  $('#methodology-copy').textContent=`V1 combines 75% opponent-adjusted historical score estimate with a 25% market anchor when spread and total exist. Each game uses 5,000 paired residual draws, rounded to final scores with a documented overtime approximation. Same-date results are excluded. The matched retrospective Brier diagnostic favored market-only (0.20765) over V1 blend (0.23125) on 107 games. No independently validated edge or V2 promotion is claimed.`;
}

function renderGameCard(game) {
  const model = modelFor(game), version = versionLabel(game);
  const {homeWin, awayWin} = model?.probabilities ?? {};
  let prediction = 'Win chance unavailable';
  if (Number.isFinite(homeWin) && Number.isFinite(awayWin)) {
    prediction = homeWin === awayWin
      ? `Even matchup · ${pct(homeWin)} each`
      : `${game[homeWin > awayWin ? 'home' : 'away'].code} ${pct(Math.max(homeWin, awayWin))}`;
  }
  const meta = state.version === 'v3'
    ? (hasMarketLines(oddsFor(game)) ? marketName(game) : 'Market lines missing')
    : coverageIncomplete(game) ? 'Report incomplete' : hasMarket(game) ? 'Saved quote' : 'No saved quote';
  return `<button class="game-card ${game.id===state.gameId?'selected':''}" data-game="${esc(game.id)}" aria-pressed="${game.id===state.gameId}">
    <div class="game-meta"><span>${tipTime(game.tip)} PT</span><span class="game-model">${meta}</span></div>
    <div class="game-teams"><div class="team-inline">${teamMark(game.away)}<span><strong>${esc(game.away.code)}</strong><small>${num(model?.awayScore)}</small></span></div><span class="game-vs">at</span><div class="team-inline">${teamMark(game.home)}<span><strong>${esc(game.home.code)}</strong><small>${num(model?.homeScore)}</small></span></div></div>
    <div class="game-prediction"><span>Predicted winner · simulated chance</span><strong>${esc(prediction)}</strong></div>
    <div class="game-bottom"><span>${version}</span>${state.version !== 'v3' && !hasMarket(game) && coverageIncomplete(game)?'<span>No saved quote</span>':''}</div>
  </button>`;
}

function renderDecision(game) {
  const model = modelFor(game), odds = oddsFor(game);
  if (!model) {
    $('#decision-summary').innerHTML = `<div class="decision-status">Forecast unavailable</div><p>${v3Unavailable(game)}</p>`;
    return;
  }
  const price=odds?.homeMoneyline;
  if (Number.isFinite(price) && Math.abs(price) >= 100) {
    const decimal=decimalOdds(price,'american');
    const risk=evaluateBet(model.samples,{market:'moneyline',side:'home',line:null,decimal});
    $('#decision-summary').innerHTML=`<div class="decision-status">Skip this price</div><div>
      <h2>${esc(game.home.code)} moneyline · ${pct(risk.settledWin, 2)} simulated vs ${pct(risk.breakEven, 2)} break-even</h2>
      <p>${versionLabel(game)} estimates ${netDollars(risk.ev * 100)} net per $100 at ${num(decimal,2)} decimal. ${esc(odds.book)} · ${marketName(game)} captured ${stamp(odds.fetchedAt)}. The book update time is unknown and the model has no independently proven betting edge. ${needsVerification(risk)?verificationNote:''} ${coverageIncomplete(game)?'Injury report coverage is incomplete.':''}</p></div>`;
  } else {
    $('#decision-summary').innerHTML=`<div class="decision-status">No saved quote</div><div><h2>No saved home moneyline for this matchup</h2><p>Fetch or enter a matching price in the Price lab. ${coverageIncomplete(game)?'Official injury report coverage is incomplete.':''}</p></div>`;
  }
}

function renderMatchup(game) {
  const model=modelFor(game), odds=oddsFor(game);
  $('#matchup-title').textContent=`${game.away.code} at ${game.home.code}`;
  if (!model) {
    $('#matchup-content').innerHTML = `<p class="empty-state">V3 unavailable. ${v3Unavailable(game)}</p>${versionComparison(game)}${bookQuotePanel(game)}`;
    return;
  }
  const ranges=model.percentiles;
  $('#matchup-content').innerHTML=`<div class="scoreboard"><div class="score-team">${teamMark(game.away)}<span class="team-name">${esc(game.away.name)}</span><strong class="score-value">${num(model.awayScore)}</strong><small class="score-range">80% draw range ${num(ranges.awayScore.p10,0)}–${num(ranges.awayScore.p90,0)}</small></div><div class="score-center"><strong>${tipTime(game.tip)}</strong>PT · pregame<br>AWAY / HOME</div><div class="score-team">${teamMark(game.home)}<span class="team-name">${esc(game.home.name)}</span><strong class="score-value">${num(model.homeScore)}</strong><small class="score-range">80% draw range ${num(ranges.homeScore.p10,0)}–${num(ranges.homeScore.p90,0)}</small></div></div><div class="win-bar-wrap"><div class="win-labels"><span>${esc(game.home.code)} home win <strong>${pct(model.probabilities.homeWin)}</strong></span><span>${esc(game.away.code)} away <strong>${pct(model.probabilities.awayWin)}</strong></span></div><div class="win-bar" role="img" aria-label="${esc(game.home.code)} estimated home win ${pct(model.probabilities.homeWin)}"><span style="width:${model.probabilities.homeWin*100}%"></span></div></div><div class="matchup-metrics"><div><small>Home margin</small><strong>${signed(model.margin)}</strong><span>${esc(game.home.code)} minus ${esc(game.away.code)}</span></div><div><small>Combined total</small><strong>${num(model.total)}</strong><span>expected points</span></div><div><small>Home spread</small><strong>${signed(odds?.homeSpread)}</strong><span>${hasMarket(game)?esc(odds.book):'No posted line'}</span></div></div>${versionComparison(game)}${bookQuotePanel(game)}<div class="distribution" id="distribution"><div class="chart-header"><h3>Simulated score distribution</h3><span class="subtle-pill">5,000 DRAWS</span></div><p class="model-note">${modelLabel(game)} · A draw range is not a confidence interval for the forecast. Calibration and model error remain uncertain.</p></div><p class="model-note">${versionLabel(game)} · ${esc(model.simulation.count||5000)} draws. ${effectiveVersion(game)!=='v1'?'Conditional availability and rotation assumptions; not calibrated.':`Historical paired errors, seed ${esc(model.simulation.seed)}.`} ${hasMarket(game)?`${marketName(game)} · ${esc(odds.book)} quote captured ${stamp(odds.fetchedAt)}; book update unknown.`:'No posted line.'}</p>`;
}




function bookQuotePanel(game) {
  const odds=oddsFor(game),probs=modelFor(game)?.probabilities ?? {};
  const price=value=>Number.isFinite(value)?`${num(decimalOdds(value,'american'),2)} <small>${value>0?'+':''}${value}</small>`:'—';
  return `<div id="book-quote-grid" class="book-quote-grid"><div class="book-quote-heading"><strong>${hasMarket(game)?esc(odds.book):'No book prices'}</strong><span>${hasMarket(game)?`${marketName(game)} · ${stamp(odds.fetchedAt)} · update time unknown`:'Enter a manual quote to compare prices'}</span></div><div class="quote-market-grid"><div><small>MONEYLINE · decimal / American</small><p>${esc(game.away.code)} <b>${price(odds?.awayMoneyline)}</b></p><p>${esc(game.home.code)} <b>${price(odds?.homeMoneyline)}</b></p><span>Sim ${pct(probs.awayWin)} / ${pct(probs.homeWin)}</span></div><div><small>SPREAD · selected home line</small><p>${esc(game.home.code)} ${signed(odds?.homeSpread)} <b>${price(odds?.homeSpreadPrice)}</b></p><p>${esc(game.away.code)} ${Number.isFinite(odds?.homeSpread)?signed(-odds.homeSpread):'—'} <b>${price(odds?.awaySpreadPrice)}</b></p><span>Home cover ${pct(probs.homeCover)} · push ${pct(probs.spreadPush)}</span></div><div><small>TOTAL · ${num(odds?.total)}</small><p>Over <b>${price(odds?.overPrice)}</b></p><p>Under <b>${price(odds?.underPrice)}</b></p><span>Over ${pct(probs.over)} · push ${pct(probs.totalPush)}</span></div></div><p class="quote-risk-note">15+ point blowout draws: ${esc(game.home.code)} ${pct(probs.homeBlowout)}, ${esc(game.away.code)} ${pct(probs.awayBlowout)}. Snapshot quotes are comparison inputs, not executable prices.</p></div>`;
}

function renderChart(game) {
  const version=effectiveVersion(game),model=modelFor(game),metric=state.chart==='total'?'total':'margin';
  const values=model.samples.map(([home,away])=>metric==='total'?home+away:home-away);
  const baseline=game.v1.samples.map(([home,away])=>metric==='total'?home+away:home-away);
  const all=version==='v2'?[...values,...baseline]:values;
  const low=Math.min(...all),high=Math.max(...all),width=(high-low||1)/24;
  const binCounts=data=>{const bins=Array(24).fill(0);for(const value of data)bins[Math.min(23,Math.floor((value-low)/width))]++;return bins;};
  const bins=binCounts(values),v1Bins=binCounts(baseline),peak=Math.max(...bins,...(version==='v2'?v1Bins:[]),1);
  const x=value=>8+(value-low)/(high-low||1)*384;
  const odds = oddsFor(game);
  const threshold=metric==='total'?odds?.total:Number.isFinite(odds?.homeSpread)?-odds.homeSpread:null;
  const center=metric==='total'?model.total:model.margin;
  const metricLabel=metric==='total'?'game total':'home margin';
  $('#distribution').innerHTML=`<div class="chart-header"><h3>Outcome distribution</h3><div class="chart-tabs" role="group" aria-label="Distribution metric"><button data-chart="margin" class="${metric==='margin'?'selected':''}">Home margin</button><button data-chart="total" class="${metric==='total'?'selected':''}">Game total</button></div></div><div class="chart-container"><svg id="score-distribution" class="histogram" viewBox="0 0 400 130" role="img" aria-label="${version.toUpperCase()} ${metricLabel} distribution, 5000 draws"><path d="M8 24H392M8 60H392M8 96H392M8 122H392" stroke="#34412b" stroke-width=".6" fill="none"/>${version==='v2'?v1Bins.map((count,index)=>`<rect x="${8+index*16}" y="${122-count/peak*109}" width="14" height="${count/peak*109}" fill="#c5f36b" opacity=".22"/>`).join(''):''}${bins.map((count,index)=>`<rect role="button" tabindex="0" data-bin="${index}" aria-label="${num(low+index*width,0)} to ${num(low+(index+1)*width,0)} points: ${count} draws, ${pct(count/values.length)}" x="${8+index*16}" y="${122-Math.max(count/peak*109,1)}" width="14" height="${Math.max(count/peak*109,1)}" rx="2" fill="${version==='v2'?'#b4a4e8':'#c5f36b'}" opacity="${count?'.78':'.2'}"><title>${count} draws · ${pct(count/values.length)}</title></rect>`).join('')}${Number.isFinite(threshold)?`<line x1="${x(threshold)}" x2="${x(threshold)}" y1="7" y2="123" stroke="#eab77d" stroke-width="1.3" stroke-dasharray="3 3"/>`:''}<line x1="${x(center)}" x2="${x(center)}" y1="5" y2="123" stroke="#dfe9d4" stroke-width="1" opacity=".8"/></svg><div id="chart-tooltip" class="chart-tooltip" hidden></div></div><div class="chart-axis"><span>${num(low,0)} pts</span><span>${metric==='total'?'Combined final score':`${esc(game.home.code)} minus ${esc(game.away.code)}`}</span><span>${num(high,0)} pts</span></div><div class="chart-legend"><span><i style="background:${version==='v2'?'#b4a4e8':'#c5f36b'}"></i>${version.toUpperCase()} ${version==='v2'?'experimental':'frozen'}${version==='v2'?' · faint green V1':''}</span><span>${Number.isFinite(threshold)?`Dashed: book threshold ${num(threshold)}`:'No posted book threshold'}</span></div><p class="chart-caution">Solid line: score estimate. Hover or focus a bar for draw frequency. More draws reduce sampling noise, not model uncertainty.</p>`;
  const tooltip=$('#chart-tooltip');
  const reveal=event=>{const bar=event.target.closest('[data-bin]');if(bar){tooltip.hidden=false;tooltip.textContent=bar.getAttribute('aria-label');}};
  $('#score-distribution').addEventListener('pointerover',reveal);
  $('#score-distribution').addEventListener('focusin',reveal);
  $('#score-distribution').addEventListener('pointerleave',()=>{tooltip.hidden=true;});
  $('#score-distribution').addEventListener('focusout',()=>{tooltip.hidden=true;});
  $('#distribution').querySelectorAll('[data-chart]').forEach(button=>button.addEventListener('click',()=>{state.chart=button.dataset.chart;renderChart(game);$('#distribution [data-chart='+state.chart+']').focus();}));
}

function versionComparison(game) {
  return `<section id="version-comparison" aria-labelledby="comparison-title">
    <h3 id="comparison-title">Worked model comparison</h3>
    <label for="compare-team">Compare team</label>
    <select id="compare-team">${['home','away'].map(side=>`<option value="${side}" ${side===state.compareSide?'selected':''}>${esc(game[side].name)} · ${side}</option>`).join('')}</select>
    <p>The win rate is the number of simulations where the selected team outscores its opponent, divided by all simulations.</p>
    <div class="comparison-models" aria-live="polite">${comparisonModels(game)}</div>
    <a href="https://mybinder.org/v2/gh/RyanHJS/degen-bets-public/main?urlpath=lab/tree/board/experiments/model_walkthrough.ipynb" target="_blank" rel="noopener">Open model walkthrough in Jupyter</a>
  </section>`;
}

function comparisonModels(game) {
  const v1Weight = game.v1.kind==='market_blend' ? '25%' : '0%';
  const models=[
    ['V1 frozen', game.v1, v1Weight==='0%' ? 'History only · 0% market weight.' : 'Historical scores with 25% market weight.'],
    ['V2 experimental', v2For(game), `Adds injury status, expected minutes and rest to the historical component. Keeps V1’s ${v1Weight} market weight.`],
    ['V3 market blend', v3For(game), `Blends the market-independent V2 scores with DraftKings scores at ${pct(state.weight, 0)} market weight.`],
  ];
  const formatCount = new Intl.NumberFormat('en-US');
  const teamIndex=state.compareSide==='home' ? 0 : 1;
  return models.map(([label,model,description])=>{
    const count=model?.samples?.length;
    const wins=model?.samples?.filter(draw=>draw[teamIndex]>draw[1-teamIndex]).length;
    const result=count
      ? `${formatCount.format(wins)} of ${formatCount.format(count)} wins · ${pct(wins/count)}`
      : 'Unavailable with the selected inputs.';
    return `<div><h4>${label}</h4><p>${description}</p><strong>${result}</strong></div>`;
  }).join('');
}

$('#matchup-content').addEventListener('change',event=>{
  if (event.target.id!=='compare-team') return;
  state.compareSide=event.target.value;
  $('.comparison-models').innerHTML=comparisonModels(currentGame());
});

function usesLegacyESPNStatus(player) {
  return /espn\.com/i.test(player.statusSource || '') &&
    !/^(?:not listed|not on current roster|unknown|pending|status pending|unknown\/pending)$/i.test(player.status || 'unknown');
}

function rotationStatus(player, coverage) {
  const official = /(?:cdn|cms)\.nba\.com/i.test(player.statusSource || '');
  const legacyFallback = !official && usesLegacyESPNStatus(player);
  const pending = player.status === 'Pending / unknown' ||
    (!official && !legacyFallback && coverage.officialReport !== 'submitted' && player.status !== 'Not on current roster');
  const status = pending ? 'Status pending' : player.status;
  const source = official ? 'Official NBA report' : legacyFallback ? 'ESPN fallback used in saved forecast' : '';
  const reported = player.reportedAt ? ` · ${stamp(player.reportedAt)}` : '';
  return `<small class="${String(status).toLowerCase()==='out'?'negative':''}">${esc(status)}</small>${source?`<a class="source-link" href="${esc(player.statusSource)}" target="_blank" rel="noopener">${source}</a><small>${official?`${pending?'Report pending':'Official status'}${reported}`:'Legacy status input'}</small>`:''}`;
}

function renderRotations(game) {
  const v2=v2For(game);
  if(!v2) {$('#lineup-warning').textContent=`V2 unavailable. ${v2Entry(game)?.reason||'Required rotation inputs are missing.'} The board shows V1.`;$('#rotation-tables').innerHTML='';return;}
  const refreshed=state.injuries.get(game.date);
  const applied=refreshed?.v2?.some(item=>item?.id===game.id) ? refreshed : null;
  const evidence=state.v2?.evidence;
  const report=applied ? `${esc(applied.source?.url ?? applied.source)} · ${stamp(applied.source?.reportedAt ?? applied.asOf)}` : evidence?.officialReportSource
    ? `<a class="source-link" href="${esc(evidence.officialReportSource)}" target="_blank" rel="noopener">Official NBA injury report</a> · ${stamp(evidence.officialReportTime)}`
    : 'Official NBA injury report unavailable';
  const incomplete=['home','away'].filter(side=>v2.teams[side].coverage.officialReport!=='submitted');
  const pending=incomplete.map(side=>game[side].code).join(', ');
  const hasESPNFallback=incomplete.some(side=>v2.teams[side].players.some(player=>usesLegacyESPNStatus(player)));
  $('#lineup-warning').innerHTML=`<p class="official-source">${report}</p>
    <strong>${incomplete.length?`Report incomplete · ${esc(pending)} not submitted or unavailable`:'Official reports submitted for both teams'}</strong>
    <p>${incomplete.length?'Player status is pending where the official report is missing. V2 uses a baseline scenario where status is unknown. ':''}${hasESPNFallback?'This saved snapshot used ESPN status for the players marked below. ':''}ESPN supplies roster and recent minutes. The modeled rotation estimates playing time under the stated assumptions. Captured ${stamp(applied?.asOf||v2.asOf||state.v2?.asOf)}.</p>`;
  $('#rotation-tables').innerHTML=['home','away'].map(side=>{
    const team=v2.teams[side],coverage=team.coverage;
    const sourceConflicts=(coverage.conflicts||[]).map(item=>`${item.player}: official ${item.official}, ESPN ${item.espn}; ${item.selected} selected.`);
    return `<details class="team-rotation" ${side==='home'?'open':''}><summary><span>${teamMark(game[side])}<strong>${esc(game[side].name)} <small>${side === 'home' ? 'Home' : 'Away'} · ${coverage.officialReport==='submitted'?'Official report submitted':'Official report pending'}</small></strong></span><span>Baseline ${num(team.baselineMinutes)} / modeled ${num(team.teamMinutes)} min <b>⌄</b></span></summary><div class="rotation-effect-grid"><div><small>Offense adjustment</small><strong>${signed(team.offenseDelta)} pts</strong><span>own scoring before blend weight</span></div><div><small>Defense adjustment</small><strong>${signed(team.defenseDelta)} pts</strong><span>opponent scoring before blend weight</span></div><div><small>Back-to-back rest</small><strong>${team.rest?.backToBack?'Yes':'No'}</strong><span>own ${signed(team.restDelta)} / allowed ${signed(team.restAllowedDelta)} pts</span></div></div><p class="rotation-note">${coverage.games}/${coverage.requestedGames} completed games · Recent minutes were weighted by availability and adjusted to 240 team minutes. </p>${sourceConflicts.length?`<details class="rotation-note source-conflicts"><summary>Source disagreements (${sourceConflicts.length})</summary><ul>${sourceConflicts.map(conflict=>`<li>${esc(conflict)}</li>`).join('')}</ul></details>`:''}<div class="table-scroll"><table><caption class="sr-only">${esc(game[side].name)} observed and modeled rotation</caption><thead><tr><th>Player / status source</th><th>Baseline min</th><th>Modeled min</th><th>Δ min</th><th>Availability weight</th><th>Pts / min</th><th>Offense /48</th><th>Allowed /48</th></tr></thead><tbody>${[...team.players].sort((a,b)=>b.baselineMinutes-a.baselineMinutes).map(player=>`<tr><td><strong>${esc(player.name)}</strong>${rotationStatus(player,coverage)}<small>${player.rosterConfirmed?'Roster matched':'Outside current roster'}</small>${player.rosterNote?`<small>${esc(player.rosterNote)}</small>`:''}</td><td>${num(player.baselineMinutes)}</td><td>${num(player.expectedMinutes)}</td><td class="${player.minutesDelta<0?'negative':'neutral'}">${signed(player.minutesDelta)}</td><td>${pct(player.availabilityWeight)}</td><td>${num(player.pointsPerMinute,2)}</td><td>${signed(player.offensePointsPer48)}</td><td>${signed(player.defensePointsPer48)}</td></tr>`).join('')}</tbody></table></div><p class="rotation-note">Baseline and expected minutes each total ${num(team.teamMinutes)}. Positive offense adds own points; positive “allowed” adds opponent points. Defensive effects are weak, confounded lineup associations, not causal on/off ratings. The independent adjustment weight is ${game.v1.kind==='market_blend'?'75%':'100%'}, with the V1 market component held fixed. ${esc(coverage.uncertainty)}</p></details>`;
  }).join('');
}

document.querySelectorAll('[data-version]').forEach(button => button.addEventListener('click', () => {
  const next = button.dataset.version;
  if (next === state.version) return;
  const v3Changed = next === 'v3' || state.version === 'v3';
  if (v3Changed) clearMarketPricing();
  state.version = next;
  render();
  if (!v3Changed) {
    state.legs = state.legs.map(leg => {
      const game = state.data.games.find(item => item.id === leg.gameId);
      return {...leg, version: effectiveVersion(game), risk: evaluateBet(modelFor(game).samples, leg)};
    });
    renderParlay();
  }
}));

$('#market-weight').addEventListener('input', event => {
  state.weight = event.target.valueAsNumber / 100;
  saveSession('degen-v3-weight', state.weight);
  clearMarketPricing();
  render();
});

$('#market-source').addEventListener('change', event => {
  selectMarketSource(state.date, event.target.value);
  clearMarketPricing();
  render();
});

$('#refresh-draftkings').addEventListener('click', async () => {
  const date = state.date, games = slateGames(date);
  state.refresh = date;
  state.refreshStatus.set(date, 'Refreshing DraftKings quotes…');
  render();
  try {
    const quotes = await state.v3.fetchSlateOdds(games);
    if (!Object.keys(quotes).length) throw new Error('No matching prices.');
    let updated = 0;
    for (const game of games) {
      delete state.refreshedOdds[game.id];
      if (!hasMarketLines(quotes[game.id])) continue;
      state.refreshedOdds[game.id] = quotes[game.id];
      updated++;
    }
    saveSession('degen-v3-odds', state.refreshedOdds);
    selectMarketSource(date, 'refreshed');
    state.refreshStatus.set(date, updated
      ? `DraftKings refresh returned ${updated} matching ${updated === 1 ? 'quote' : 'quotes'}.`
      : 'DraftKings returned no matching spread and total for this slate.');
    if (state.version === 'v3' && (state.date === date ||
      state.legs.some(leg => games.some(game => game.id === leg.gameId)))) clearMarketPricing();
  } catch {
    state.refreshStatus.set(date, 'DraftKings refresh failed. Your selected source is still in use.');
  } finally {
    state.refresh = null;
    render();
  }
});
function injurySource(label, url) {
  return /^https:\/\//i.test(url ?? '')
    ? `<a href="${esc(url)}" target="_blank" rel="noopener">${label}</a>`
    : label;
}

function renderInjuryStatus() {
  const {date} = state;
  const game = currentGame();
  const matchups = slateGames(date).length;
  const pending = state.injuryRequests.has(date);
  const failed = state.injuryErrors.has(date);
  const cached = state.injuries.get(date);
  const capture = cached?.games?.[game?.id];
  const saved = v2For(game);
  const applied = Array.isArray(cached?.v2) && cached.v2.includes(saved);
  const evidence = state.v2?.evidence;
  const officialUrl = applied ? (cached.source?.url ?? cached.source) : evidence?.officialReportSource;
  const officialTime = applied ? (cached.source?.reportedAt ?? cached.asOf) : evidence?.officialReportTime;
  const teams = game ? ['away', 'home'].map(side => ({
    team: game[side],
    coverage: saved?.teams[side].coverage,
    espn: capture?.teams.find(report => report.team === game[side].code),
  })) : [];
  const submitted = teams.filter(({coverage}) => coverage?.officialReport === 'submitted').length;
  const reportStatus = !teams.length || !saved ? 'Official coverage unavailable'
    : submitted === 2 ? 'Both official reports submitted' : 'Official reports incomplete';

  const partial = Number.isInteger(cached?.updated) && cached.updated < matchups;
  const refreshStatus = partial ? `ESPN updated ${cached.updated} of ${matchups} matchups` : 'ESPN refresh saved';
  $('#refresh-injuries').disabled = pending || !matchups;
  const status = $('#injury-status');
  const complete = submitted === 2 && !partial;
  status.dataset.state = pending ? 'pending' : failed ? 'failed' : complete ? 'complete' : 'incomplete';
  status.dataset.icon = pending ? '…' : failed || !complete ? '!' : '✓';
  status.textContent = pending ? 'Checking ESPN matchup updates…'
    : failed ? `Refresh failed. ${capture ? 'Showing the last ESPN capture.' : 'Showing saved rotation inputs.'}`
    : cached?.capturedAt ? `${refreshStatus} · ${reportStatus}` : reportStatus;
  const model = applied ? 'The rotation forecast uses the updated snapshot.' : 'The rotation forecast uses its saved inputs.';
  $('#injury-model').textContent = `${game ? `${game.away.code} at ${game.home.code} · ` : ''}${model}`;

  $('#injury-coverage').innerHTML = teams.map(({team, coverage, espn}) => {
    const official = coverage?.officialReport === 'submitted';
    const label = official ? 'Official report submitted'
      : coverage ? 'Official report missing or unavailable' : 'Official coverage unavailable';
    const conflicts = coverage?.conflicts?.length ?? 0;
    return `<li><strong>${esc(team.code)} <span>${esc(team.name)}</span></strong>
      <span class="injury-team-state" data-coverage="${official ? 'complete' : 'incomplete'}">${official ? '✓' : '!'} ${label}</span>
      ${cached?.capturedAt ? `<span>${espn ? 'ESPN player updates available' : 'No ESPN updates captured for this team'}</span>` : ''}
      ${conflicts ? `<span>${conflicts} source ${conflicts === 1 ? 'disagreement' : 'disagreements'} in rotation inputs</span>` : ''}
    </li>`;
  }).join('');

  const reports = $('#injury-detail');
  reports.hidden = !officialUrl && !cached?.capturedAt;
  $('#live-injuries').innerHTML = `
    ${officialUrl ? `<p>${injurySource('Official NBA injury report', officialUrl)} · ${esc(stamp(officialTime))}</p>` : ''}
    ${cached?.capturedAt ? `<p>Last successful ESPN slate refresh · ${esc(stamp(cached.capturedAt))}
      ${Number.isInteger(cached.updated) ? ` · ${cached.updated} of ${matchups} matchups updated` : ''}</p>` : ''}
    ${capture ? `<p>${injurySource('ESPN matchup capture', capture.source)} · ${esc(stamp(capture.capturedAt))}</p>
      <ul>${capture.teams.flatMap(({team, players}) => players.map(player =>
        `<li><strong>${esc(team)} · ${esc(player.name)}</strong> · ${esc(player.status)} · ${esc(stamp(player.reportedAt))}</li>`
      )).join('')}</ul>` : ''}
    ${teams.flatMap(({team, coverage}) => coverage?.conflicts?.map(conflict =>
      `<p>${esc(team.code)} · ${esc(conflict.player)} · official ${esc(conflict.official)} · ESPN ${esc(conflict.espn)} · ${esc(conflict.selected)} used</p>`
    ) ?? []).join('')}`;
}

$('#refresh-injuries').addEventListener('click', async () => {
  const {date}=state;
  state.injuryRequests.add(date);
  state.injuryErrors.delete(date);
  renderInjuryStatus();
  try {
    state.injuries.set(date, await boardData('injuries', date, 'POST'));
  } catch {
    state.injuryErrors.add(date);
  } finally {
    state.injuryRequests.delete(date);
    render();
  }
});

async function loadPublishedUpdates(date) {
  const [injuries, sportsbook] = await Promise.allSettled([
    boardData('injuries', date), boardData('sportsbook', date),
  ]);
  if (injuries.status === 'fulfilled' && injuries.value.capturedAt && !state.injuries.get(date)?.capturedAt) {
    state.injuries.set(date, injuries.value);
  }
  if (sportsbook.status === 'fulfilled') {
    for (const game of slateGames(date)) {
      const quote = sportsbook.value.games[game.id];
      if (!state.v3?.usableMarketOdds(game, quote)) continue;
      const existing = state.refreshedOdds[game.id];
      if (!existing || Date.parse(quote.fetchedAt) > Date.parse(existing.fetchedAt)) state.refreshedOdds[game.id] = quote;
    }
  }
  if (state.date === date) render();
}

function updateMarketOptions() {
  const game=currentGame(),market=$('#price-market').value;
  if (!game) return;
  const previous=$('#price-side').value;
  $('#price-side').innerHTML=market==='total'?'<option value="over">Over</option><option value="under">Under</option>':`<option value="home">${esc(game.home.code)} home</option><option value="away">${esc(game.away.code)} away</option>`;
  if([...$('#price-side').options].some(option=>option.value===previous)) $('#price-side').value=previous;
  $('#price-line').disabled=market==='moneyline';
  $('#price-line').required=market!=='moneyline';
  $('#price-line').placeholder=market==='moneyline'?'Not needed for ML':market==='total'?'e.g. 225.5':'Selected team, e.g. −4.5';
}

function quoteLabel(quote) {
  const game=state.data.games.find(item=>item.id===quote.gameId);
  const side=['home','away'].includes(quote.side)?game[quote.side].code:quote.side;
  return quote.market==='total'?`${quote.side==='over'?'Over':'Under'} ${quote.line}`:`${side} ${quote.market==='moneyline'?'ML':`${quote.line>0?'+':''}${quote.line}`}`;
}

function stakeBreakdown({risk, decimal, stake}) {
  const wins = Math.round(risk.win * risk.count);
  const losses = Math.round(risk.loss * risk.count);
  const minimumCents = wins ? 101 + Math.floor(100 * losses / wins) : null;
  const winPayout = decimal * stake;
  const averageGross = (risk.win * decimal + risk.push) * stake;
  return `<table class="stake-outcomes">
    <thead><tr><th scope="col">Outcome</th><th scope="col">Out of 100</th><th scope="col">Paid back</th><th scope="col">Net</th></tr></thead>
    <tbody>
      <tr><th scope="row">Win</th><td>${num(risk.win * 100)}</td><td>$${num(winPayout, 2)}</td><td>${netDollars(stake * (decimal - 1))}</td></tr>
      <tr><th scope="row">Loss</th><td>${num(risk.loss * 100)}</td><td>$0.00</td><td>${netDollars(-stake)}</td></tr>
      <tr><th scope="row">Refund</th><td>${num(risk.push * 100)}</td><td>$${num(stake, 2)}</td><td>$0.00</td></tr>
    </tbody></table>
    <dl class="stake-metrics">
      <div><dt>Average paid back (gross)</dt><dd>$${num(averageGross, 2)}</dd></div>
      <div><dt>Average profit or loss (net)</dt><dd>${netDollars(stake * risk.ev)}</dd></div>
      <div><dt>Fair decimal odds (break even)</dt><dd>${num(risk.fairDecimal, 4)}</dd></div>
      <div><dt>Minimum odds for positive average net</dt><dd>${minimumCents === null ? 'No finite price' : num(minimumCents / 100, 2)}</dd></div>
    </dl>
    <p class="stake-note">Based on ${risk.count.toLocaleString('en-US')} model draws at the same price and stake. Paid back includes returned stake. Pushes refund the stake. Minimum odds use two decimal places and assume a positive stake. Amounts exclude fees.</p>`;
}

function renderSavedStake(game) {
  const target = $('#saved-stake-result');
  const model = modelFor(game), odds = oddsFor(game);
  if (game && !model) {
    target.textContent = v3Unavailable(game);
    return;
  }
  const prices = [['home', odds?.homeMoneyline], ['away', odds?.awayMoneyline]]
    .filter(([, price]) => Number.isFinite(price) && Math.abs(price) >= 100)
    .map(([side, price]) => ({side, price, decimal: decimalOdds(price, 'american')}));
  if (!prices.length) {
    target.textContent = 'No saved moneyline for this matchup. Fetch or enter a price below.';
    return;
  }
  const {side, price, decimal} = prices.sort((a, b) => a.decimal - b.decimal)[0];
  const stake = readStake();
  if (stake === null) {
    target.textContent = 'Enter a nonnegative research stake below.';
    return;
  }
  const quote = {gameId: game.id, market: 'moneyline', side, decimal, stake};
  const risk = evaluateBet(model.samples, quote);
  target.innerHTML = `<p class="stake-quote"><strong>${esc(quoteLabel(quote))} · $${num(stake, 2)} stake</strong>
    <span>${versionLabel(game)} · ${num(decimal, 2)} decimal (${price > 0 ? '+' + price : price} American) · ${esc(odds.book)} · ${marketName(game)}</span></p>
    ${stakeBreakdown({...quote, risk})}
    <p class="stake-note">Payouts use the original American odds. Current book prices may differ.</p>`;
}

function quoteReasons(quote) {
  const game=state.data.games.find(item=>item.id===quote.gameId),captured=new Date(quote.capturedAt).getTime(),now=Date.now();
  const reasons=[];
  if(!Number.isFinite(captured)) reasons.push('Quote capture time is missing.');
  else if(captured>now+60000) reasons.push('Quote capture time is in the future.');
  else if(now-captured>3600000) reasons.push('Quote is stale. It is more than 60 minutes old.');
  if(new Date(game.tip).getTime()<=now) reasons.push('This saved game has started or is in the past.');
  reasons.push('The model has no independently proven betting edge.');
  return reasons;
}

function quoteAge(capturedAt) {
  if (!capturedAt || !Number.isFinite(Date.parse(capturedAt))) return 'capture time unavailable';
  const minutes = Math.floor((Date.now() - new Date(capturedAt).getTime()) / 60000);
  return minutes < 0 ? 'future timestamp' : minutes === 0 ? 'less than 1 min ago' : `${minutes} min ago`;
}

function quoteSource(quote) {
  const origin = quote.source ? quote.source : 'manual';
  return `${quote.book} · ${origin} · captured ${stamp(quote.capturedAt)} · ${quoteAge(quote.capturedAt)}`;
}

function showQuote(quote, evaluated) {
  const risk=quote.risk,reasons=quoteReasons(quote);
  const source=esc(quoteSource(quote));
  $('#price-result').className='price-results';
  $('#price-result').innerHTML=`<div class="quote-heading"><strong>${esc(quoteLabel(quote))}</strong><span class="readout pass">${evaluated ? 'Sandbox comparison' : 'Fetched preview'}</span></div>
    <p class="quote-source">${source} · ${versionLabel(currentGame())} · decimal ${quote.decimal}</p>
    ${stakeBreakdown(quote)}
    <div class="result-grid price-details"><div><small>Simulated win, settled</small><strong>${pct(risk.settledWin, 2)}</strong><span>Push ${pct(risk.push)}</span></div>
    <div><small>Break-even, settled</small><strong>${pct(risk.breakEven, 2)}</strong><span>Excludes refunded bets</span></div>
    <div><small>Simulation sampling error</small><strong>±${num(risk.monteCarloSE*1.96*100)}pp</strong><span>Sampling only · 95% interval</span></div></div>
    <p class="result-message">${reasons.map(esc).join(' ')} ${needsVerification(risk)?verificationNote:''}</p>`;
  if (!evaluated) return;
  $('#add-leg').disabled=quote.market==='total';
  priceTicket.hidden=quote.market==='total';
  if (!priceTicket.hidden) priceTicket.href=`strategy.html?date=${state.date}&version=${state.version}&ticket=price`;
  $('#add-leg').textContent=quote.market==='total'?'Totals are excluded from this parlay sandbox':'＋ Add to research parlay';
  $('#decision-summary').innerHTML=`<div class="decision-status">Skip this price</div><div><h2>${esc(quoteLabel(quote))} · ${pct(risk.settledWin, 2)} simulated vs ${pct(risk.breakEven, 2)} break-even</h2>
    <p>${source}. ${versionLabel(currentGame())} estimates ${netDollars(risk.ev * 100)} net per $100. ${esc(reasons.join(' '))} ${needsVerification(risk)?verificationNote:''}</p></div>`;
}

function readPriceQuote() {
  const market = $('#price-market').value;
  const lineInput = $('#price-line');
  if (market !== 'moneyline' && lineInput.value === '') throw new Error('Enter the matching line.');
  const origin = fetchedQuote ?? {book: $('#price-book').value, capturedAt: $('#price-captured').value};
  return {
    ...origin,
    gameId: state.gameId,
    market,
    side: $('#price-side').value,
    line: market === 'moneyline' ? null : lineInput.valueAsNumber,
    decimal: decimalOdds($('#price-odds').value, $('#price-format').value),
  };
}

function renderPriceQuote() {
  const evaluated = Boolean(state.quote);
  const game = currentGame(), model = modelFor(game);
  if (game && !model) {
    $('#add-leg').disabled = true;
    priceTicket.hidden = true;
    $('#price-result').className = 'result-placeholder forecast-unavailable';
    $('#price-result').textContent = v3Unavailable(game);
    return;
  }
  if (!evaluated && !fetchedQuote) return;
  const stake = readStake();
  if (stake === null) {
    $('#add-leg').disabled = true;
    priceTicket.hidden = true;
    $('#price-result').textContent = 'Enter a nonnegative research stake.';
    return;
  }
  const quote = {...(state.quote ?? readPriceQuote()), version: effectiveVersion(game), stake};
  quote.risk = evaluateBet(model.samples, quote);
  if (evaluated) state.quote = quote;
  showQuote(quote, evaluated);
}

function clearQuote() {
  if (state.quote) renderDecision(currentGame());
  state.quote=null;
  $('#add-leg').disabled=true;
  priceTicket.hidden=true;
  $('#add-leg').textContent='＋ Add to research parlay';
  $('#price-result').className='result-placeholder';
  $('#price-result').textContent='Fetch or enter a quote to see break-even, refund chance and expected net.';
}

function paperPick(game, preset) {
  const probabilities = modelFor(game)?.probabilities;
  const home = probabilities?.homeWin, away = probabilities?.awayWin;
  if (!Number.isFinite(home) || !Number.isFinite(away)) {
    return {status: 'unavailable', reason: 'Selected forecast unavailable.'};
  }
  if (home === away) return {status: 'pass', reason: 'The forecast gives both teams the same win chance.'};
  const side = home > away ? 'home' : 'away';
  const odds = oddsFor(game);
  const prices = [odds?.homeMoneyline, odds?.awayMoneyline];
  const verifiedPair = odds?.book && prices.every(price => Number.isFinite(price) && Math.abs(price) >= 100)
    && Date.parse(odds.fetchedAt) < Date.parse(game.tip) && Date.parse(odds.fetchedAt) <= Date.now();
  if (!verifiedPair) {
    return {side, status: 'unavailable', reason: 'Two pregame moneylines from one book are required. For an upcoming game, check DraftKings refresh in V3.'};
  }
  const [homePrice, awayPrice] = prices.map(price => decimalOdds(price, 'american'));
  const price = odds[side === 'home' ? 'homeMoneyline' : 'awayMoneyline'];
  const quote = `${odds.book} ${price > 0 ? '+' : ''}${price} · ${marketName(game)} · captured ${stamp(odds.fetchedAt)}`;
  const difference = side === 'home' ? homePrice - awayPrice : awayPrice - homePrice;
  if (difference >= 0) {
    return {side, quote, status: 'pass', reason: difference === 0 ? 'The book prices both sides equally.' : 'The model picked the underdog.'};
  }
  const schedule = state.picksSchedule?.games?.[game.id];
  const matchedSchedule = schedule?.date === game.date && Date.parse(schedule.tip) === Date.parse(game.tip)
    && schedule.home === game.home.code && schedule.away === game.away.code;
  if (preset === 'away') {
    if (side !== 'away') return {side, quote, status: 'pass', reason: 'The model picked the home favorite.'};
    if (!matchedSchedule || typeof schedule.neutral !== 'boolean') {
      return {side, quote, status: 'unavailable', reason: 'Venue verification is missing.'};
    }
    if (schedule.neutral) return {side, quote, status: 'pass', reason: 'Neutral venue.'};
  } else {
    const rest = matchedSchedule ? schedule.backToBack : null;
    if (!['home', 'away'].every(team => typeof rest?.[team] === 'boolean')) {
      return {side, quote, status: 'unavailable', reason: 'The prior-day schedule or final is unverified.'};
    }
    if (!rest[side]) return {side, quote, status: 'pass', reason: 'The favorite did not play the previous Eastern date.'};
  }
  const archived = Date.parse(game.tip) <= Date.now() || (game.status && game.status !== 'STATUS_SCHEDULED');
  return {side, quote, status: 'match', reason: archived ? 'Matches the rule on the saved slate.' : 'Matches the paper rule at the captured price.'};
}

function spreadPregame(game, now=Date.now()) {
  return Date.parse(game.tip) > now && (!game.status || game.status === 'STATUS_SCHEDULED');
}

function spreadQuote(game, now) {
  const candidates = [
    state.spreadSlates.get(game.date)?.quotes?.[game.id],
    state.refreshedOdds[game.id],
    game.odds,
  ].filter(odds => odds?.book === 'DraftKings');
  const eligible = candidates.filter(odds => state.v3?.usableMarketOdds(game, odds, now));
  const odds = eligible.sort((left, right) => Date.parse(right.fetchedAt) - Date.parse(left.fetchedAt))[0];
  const expired = candidates.some(quote => {
    const captured = Date.parse(quote.fetchedAt);
    return captured <= now && state.v3?.usableMarketOdds(game, quote, captured);
  });
  return {odds, expired};
}

async function refreshSpreadQuotes(force=false) {
  const date = state.date;
  const previous = state.spreadSlates.get(date);
  if (!state.v3 || !slateGames(date).some(game => spreadPregame(game))
      || previous?.pending || (previous && !force)) return;
  const request = {pending: true, quotes: previous?.quotes};
  state.spreadSlates.set(date, request);
  renderPicks(slateGames(date));
  try {
    request.quotes = await state.v3.fetchSlateOdds(slateGames(date));
  } catch {
    request.failed = true;
  } finally {
    request.pending = false;
    if (state.date === date && picksPreset.value === 'spread') renderPicks(slateGames(date));
  }
}

function paperSpread(game) {
  const now = Date.now();
  if (!spreadPregame(game, now)) {
    return {status: 'unavailable', reason: 'The pregame window has closed.'};
  }
  const {odds, expired} = spreadQuote(game, now);
  if (!odds) {
    return {status: 'unavailable', reason: expired
      ? 'The previous DraftKings capture has expired.'
      : 'No matched pregame DraftKings spread and total.'};
  }
  const source = odds === game.odds ? 'Saved snapshot' : 'Refreshed quote';
  const capture = {odds, source};
  const model = state.v3.buildV3(game, v2For(game), spreadWeight, odds);
  if (!Number.isFinite(model?.margin)) {
    return {status: 'unavailable', reason: 'A V2 rotation forecast is required for this V3 blend.', capture};
  }
  const marketMargin = -odds.homeSpread;
  const homeEdge = model.margin - marketMargin;
  const edge = Math.abs(homeEdge);
  const winner = model.margin > 0 ? game.home.code : model.margin < 0 ? game.away.code : 'Even projection';
  const projection = {winner, modelMargin: model.margin, marketMargin, edge};
  if (homeEdge === 0) return {status: 'pass', reason: 'Model and market agree. No spread side.', projection, capture};
  const side = homeEdge > 0 ? 'home' : 'away';
  const line = side === 'home' ? odds.homeSpread : -odds.homeSpread;
  const price = odds[side === 'home' ? 'homeSpreadPrice' : 'awaySpreadPrice'];
  const selection = {side, line, price, book: odds.book, source, capturedAt: odds.fetchedAt};
  if (edge < spreadMinimum) {
    return {status: 'pass', reason: 'Unrounded edge is below 3 points.', projection, selection, capture};
  }
  if (!Number.isFinite(price) || Math.abs(price) < 100) {
    return {status: 'unavailable', reason: 'The selected side has no price in this book capture.', projection, selection, capture};
  }
  return {status: 'match', reason: 'Clears the 3-point minimum.', projection, selection, capture};
}

function renderPicks(games) {
  const preset = picksPreset.value;
  const spread = preset === 'spread';
  $('#picks-moneyline-note').hidden = spread;
  $('#picks-spread-note').hidden = !spread;
  const results = games.map(game => ({game, ...(spread ? paperSpread(game) : paperPick(game, preset))}));
  if (spread) {
    const request = state.spreadSlates.get(state.date);
    const upcoming = games.filter(game => spreadPregame(game)).length;
    const refreshed = results.filter(row => row.capture?.source === 'Refreshed quote').length;
    const saved = results.filter(row => row.capture?.source === 'Saved snapshot').length;
    const coverage = `${refreshed} refreshed and ${saved} saved captures for ${upcoming} pregame matchups.`;
    $('#picks-spread-refresh').disabled = !upcoming || !state.v3 || Boolean(request?.pending);
    $('#picks-spread-status').textContent = !upcoming ? 'The selected slate has no remaining pregame matchups.'
      : !state.v3 ? 'The DraftKings refresh is unavailable. Reload the board to retry.'
      : request?.pending ? 'Loading DraftKings quotes…'
      : request?.failed ? `DraftKings refresh unavailable. ${coverage}`
      : coverage;
  }
  const matches = results.filter(result => result.status === 'match').length;
  const unavailable = results.filter(result => result.status === 'unavailable').length;
  $('#picks-summary').textContent = games.length
    ? `${matches} of ${games.length} match the paper rule. ${unavailable} unavailable.` : 'No games in this saved date.';
  const labels = {match: 'Paper match', pass: 'Pass', unavailable: 'Inputs unavailable'};
  $('#picks-games').innerHTML = results.map(({game, status, side, quote, reason, projection, selection, capture}) => `
    <article class="paper-pick" data-status="${status}">
      <h3>${esc(game.away.code)} at ${esc(game.home.code)}</h3>
      <p><strong>${labels[status]}</strong> · ${esc(reason)}</p>
      ${side ? `<p>${esc(versionLabel(game))} pick · ${esc(game[side].name)}</p>` : ''}
      ${quote ? `<p class="microcopy">${esc(quote)}</p>` : ''}
      ${projection ? `<p>Projected outright winner · <b>${esc(projection.winner)}</b></p>
        <p>Home margin · Model ${signed(projection.modelMargin)} · Market ${signed(projection.marketMargin)}</p>
        <p>Spread edge · ${num(projection.edge, 2)} pts</p>` : ''}
      ${selection ? `<p>Spread side · <b>${esc(game[selection.side].code)} ${selection.line > 0 ? '+' : ''}${selection.line}</b></p>
        <p class="microcopy">${esc(selection.book)} ${Number.isFinite(selection.price) && Math.abs(selection.price) >= 100
          ? (selection.price > 0 ? '+' : '') + selection.price : 'price unavailable'} · ${esc(selection.source)} · captured ${stamp(selection.capturedAt)}</p>` : ''}
      ${capture && !selection ? `<p class="microcopy">${esc(capture.odds.book)} · ${esc(capture.source)} · captured ${stamp(capture.odds.fetchedAt)}</p>` : ''}
      ${status === 'match' ? `<button type="button" class="secondary-button" data-pick-game="${esc(game.id)}" data-pick-side="${side ?? selection.side}">Check price in Price Lab</button>` : ''}
    </article>`).join('');
}

picksPreset.addEventListener('change', () => {
  renderPicks(slateGames(state.date));
  if (picksPreset.value === 'spread') void refreshSpreadQuotes();
});
$('#picks-spread-refresh').addEventListener('click', () => void refreshSpreadQuotes(true));
$('#picks-games').addEventListener('click', event => {
  const button = event.target.closest('[data-pick-game]');
  if (!button) return;
  const spread = picksPreset.value === 'spread';
  let selection;
  if (spread) {
    const game = slateGames(state.date).find(item => item.id === button.dataset.pickGame);
    if (!game) return;
    const pick = paperSpread(game);
    if (pick.status !== 'match') {
      renderPicks(slateGames(state.date));
      return;
    }
    selection = pick.selection;
    const selectedOdds = pick.capture.odds;
    const source = selectedOdds === game.odds ? 'saved' : 'refreshed';
    if (state.version !== 'v3' || state.weight !== spreadWeight
        || oddsFor(game, 'v3') !== selectedOdds || marketSource(game.date) !== source) {
      clearMarketPricing();
      if (source === 'refreshed') {
        state.refreshedOdds[game.id] = selectedOdds;
        saveSession('degen-v3-odds', state.refreshedOdds);
      }
      selectMarketSource(game.date, source);
      state.version = 'v3';
      state.weight = spreadWeight;
      saveSession('degen-v3-weight', state.weight);
    }
  }
  state.gameId = button.dataset.pickGame;
  $('#price-market').value = spread ? 'spread' : 'moneyline';
  resetPriceInputs();
  $('#price-book').selectedIndex = 0;
  render();
  $('#price-side').value = selection?.side ?? button.dataset.pickSide;
  if (selection) {
    $('#price-format').value = 'american';
    $('#price-line').value = selection.line;
    $('#price-odds').value = selection.price;
    loadCapturedPrice(selection);
  }
  location.hash = 'price-lab';
  $('#price-odds').focus();
});

function resetPriceInputs() {
  invalidatePrice();
  for (const id of ['price-odds', 'price-line', 'price-captured']) $(`#${id}`).value = '';
}

function loadCapturedPrice({book, capturedAt, source}) {
  fetchedQuote = {book, capturedAt, source};
  const captured = new Date(capturedAt);
  if (Number.isFinite(captured.getTime())) {
    const localTime = new Date(captured.getTime() - captured.getTimezoneOffset() * 60000);
    $('#price-captured').value = localTime.toISOString().slice(0, -1);
  }
  fetchStatus.textContent = quoteSource(fetchedQuote);
  renderPriceQuote();
}

function renderShortlist(games) {
  const rows=[], missing=[];
  for (const game of games) {
    const odds=oddsFor(game), model=modelFor(game);
    if (!model) {
      missing.push(game);
      continue;
    }
    const definitions=odds?.book ? [
      ['moneyline','home',null,odds.homeMoneyline], ['moneyline','away',null,odds.awayMoneyline],
      ['spread','home',odds.homeSpread,odds.homeSpreadPrice],
      ['spread','away',Number.isFinite(odds.homeSpread)?-odds.homeSpread:null,odds.awaySpreadPrice],
      ['total','over',odds.total,odds.overPrice], ['total','under',odds.total,odds.underPrice],
    ] : [];
    const usable=definitions.filter(([market,,line,price])=>
      Number.isFinite(price) && Math.abs(price) >= 100 && (market==='moneyline' || Number.isFinite(line)));
    if (!usable.length) missing.push(game);
    for (const [market,side,line,price] of usable) {
      const quote={gameId:game.id,market,side,line,decimal:decimalOdds(price,'american')};
      rows.push({game,quote,price,risk:evaluateBet(model.samples,quote)});
    }
  }
  rows.sort((a,b)=>b.risk.ev-a.risk.ev);
  const quoted=rows.slice(0,5).map(({game,quote,price,risk},index)=>{
    const belowBreakEven=risk.settledWin !== null && risk.settledWin < risk.breakEven;
    const id=`watch-quote-${index}`;
    const odds=oddsFor(game);
    return `<article class="watch-card" aria-labelledby="${id}">
      <h3 id="${id}">${esc(game.away.code)} at ${esc(game.home.code)} · ${esc(quoteLabel(quote))}</h3>
      <p class="watch-source">${versionLabel(game)} · ${esc(odds.book)} ${price>0?'+':''}${price} · ${marketName(game)} captured ${stamp(odds.fetchedAt)}</p>
      <dl class="watch-metrics">
        <div><dt>Simulated win</dt><dd>${pct(risk.settledWin, 2)}</dd></div>
        <div><dt>Required win rate</dt><dd>${pct(risk.breakEven, 2)}</dd></div>
        <div><dt>Expected net per $100</dt><dd>${netDollars(risk.ev * 100)}</dd></div>
      </dl>
      ${risk.push>0?`<p>${pct(risk.push, 2)} of simulations refund the stake.</p>`:''}
      <p><strong>Why skip</strong> · Book update time unknown. The model has no independently proven betting edge.${belowBreakEven?' The simulated chance is below break-even.':''}${coverageIncomplete(game)?' Official injury report coverage is incomplete.':''}</p>
      ${needsVerification(risk)?`<p class="verification-note">${verificationNote}</p>`:''}
      <button type="button" class="secondary-button" data-watch-quote="${index}">Load in Price Lab</button>
    </article>`;
  });
  const unquoted=missing.map((game,index)=>`<article class="watch-card" aria-labelledby="watch-missing-${index}">
    <h3 id="watch-missing-${index}">${esc(game.away.code)} at ${esc(game.home.code)}</h3>
    <p>${modelFor(game) ? 'No quote from the selected source.' : v3Unavailable(game)}</p>
    ${modelFor(game) ? `<button type="button" class="secondary-button" data-watch-game="${esc(game.id)}">Open matchup in Price Lab</button>` : ''}
  </article>`);
  const watch=$('#shortlist-body');
  watch.innerHTML=[...quoted,...unquoted].join('') || '<p>No games in this saved date.</p>';
  watch.onclick=event=>{
    const button=event.target.closest('button');
    if (!button) return;
    const entry=rows[button.dataset.watchQuote];
    const game=entry?.game ?? games.find(item=>item.id===button.dataset.watchGame);
    if (!game) return;
    invalidatePrice();
    state.gameId=game.id;
    $('#price-market').value=entry?.quote.market ?? 'moneyline';
    render();
    const quote=entry?.quote;
    $('#price-side').value=quote?.side ?? 'home';
    $('#price-format').value='decimal';
    $('#price-line').value=quote?.line ?? '';
    $('#price-odds').value=quote?.decimal ?? '';
    $('#price-captured').value='';
    if (quote) {
      const odds=oddsFor(game);
      loadCapturedPrice({book: odds.book, capturedAt: odds.fetchedAt, source: marketName(game)});
    }
    location.hash='price-lab';
    $('#price-odds').focus();
  };
}

function resetQuoteFetch() {
  quoteRequest = null;
  fetchedQuote = null;
  fetchButton.disabled = !modelFor(currentGame());
  fetchStatus.textContent = '';
}

function invalidatePrice(event) {
  if (fetchedQuote) {
    const edited = event?.target.id;
    if (!edited || ['price-game', 'price-market', 'price-side'].includes(edited)) {
      $('#price-odds').value = '';
      $('#price-line').value = '';
    }
    if (edited !== 'price-captured') $('#price-captured').value = '';
    if (edited !== 'price-book') $('#price-book').selectedIndex = 0;
  }
  clearQuote();
  resetQuoteFetch();
}

function clearMarketPricing() {
  resetPriceInputs();
  if (state.legs.length) {
    state.legs = [];
    $('#parlay-message').textContent = 'Parlay cleared because the market inputs changed.';
    renderParlay();
  }
}

fetchButton.addEventListener('click', async () => {
  const game=currentGame(), market=$('#price-market').value, side=$('#price-side').value;
  const request = Symbol();
  quoteRequest = request;
  fetchButton.disabled = true;
  fetchStatus.textContent = 'Fetching quote…';
  try {
    const result = await fetchQuote({game,market,side});
    if (quoteRequest !== request) return;
    const {book, decimal, line, capturedAt, source} = result;
    const captured = new Date(capturedAt);
    if (!book || !source || !capturedAt || !Number.isFinite(captured.getTime()) ||
        !Number.isFinite(decimal) || decimal <= 1 ||
        (market === 'moneyline' ? line !== null : !Number.isFinite(line))) {
      throw new Error('Incomplete quote');
    }

    clearQuote();
    fetchedQuote = {book, capturedAt, source};
    const localTime = new Date(captured.getTime() - captured.getTimezoneOffset() * 60000);
    $('#price-format').value = 'decimal';
    $('#price-odds').value = decimal;
    $('#price-line').value = line ?? '';
    $('#price-captured').value = localTime.toISOString().slice(0, -1);
    fetchStatus.textContent = quoteSource(fetchedQuote);
    renderPriceQuote();
  } catch {
    if (quoteRequest === request) {
      fetchStatus.textContent = 'Unable to fetch a matching quote. You can enter a price manually.';
    }
  } finally {
    if (quoteRequest === request) {
      quoteRequest = null;
      fetchButton.disabled = false;
    }
  }
});

priceForm.addEventListener('submit',event=>{
  event.preventDefault();
  if (quoteRequest) {
    quoteRequest = null;
    fetchButton.disabled = false;
    fetchStatus.textContent = '';
  }
  try {
    state.quote = readPriceQuote();
    renderPriceQuote();
  } catch(error) {
    clearQuote();$('#price-result').textContent=error.message;
  }
});
priceTicket.addEventListener('click',()=>{
  const quote=state.quote;
  if (!quote || quote.market==='total' || priceTicket.hidden) return;
  const {gameId,side,market,decimal,stake,book,capturedAt,updatedAt}=quote;
  saveSession('degen-price-ticket',{
    date:state.date, version:state.version, gameId, side, market, line:quote.line ?? 0, decimal, stake,
    book, capturedAt, updatedAt, source:quote.source || 'Manual price',
  });
});
priceForm.addEventListener('input',event=>{
  if (event.target === stakeInput) {
    renderSavedStake(currentGame());
    renderPriceQuote();
  } else {
    invalidatePrice(event);
  }
});
$('#price-market').addEventListener('change',updateMarketOptions);
$('#price-game').addEventListener('change',()=>{
  invalidatePrice();
  state.gameId=$('#price-game').value;
  state.date=currentGame().date;
  render();
});

function renderParlay() {
  $('#parlay-legs').innerHTML=state.legs.length?state.legs.map((leg,index)=>{
    const game=state.data.games.find(item=>item.id===leg.gameId);
    return `<div class="slip-leg"><strong>${esc(quoteLabel(leg))} · ${num(leg.decimal,2)}</strong><p>${esc(game.away.code)} at ${esc(game.home.code)} · ${leg.version.toUpperCase()} · push ${pct(leg.risk.push)}</p><small>${esc(quoteSource(leg))}</small><button class="remove-leg" data-remove="${index}" aria-label="Remove ${esc(quoteLabel(leg))}">×</button></div>`;
  }).join(''):'<div class="empty-slip"><div class="slip-art"><span></span><span></span><span></span></div><h3>No legs added yet.</h3><p>Evaluate a price, then add a moneyline or spread.<br>Choose different games. No bet is placed.</p></div>';
  if(state.legs.length<2) {$('#parlay-result').innerHTML=state.legs.length?'<p class="result-message parlay-prompt">Add one different game to compare the combined risk.</p>':'';return;}
  const risk=evaluateParlay(state.legs),stake=Number($('#parlay-stake').value);
  if(!Number.isFinite(stake)||stake<0) {$('#parlay-result').innerHTML='<p class="result-message parlay-prompt">Use a nonnegative research stake.</p>';return;}
  const mixed=new Set(state.legs.map(leg=>leg.version)).size>1;
  $('#parlay-result').innerHTML=`<div class="parlay-result"><h3>${state.legs.length} legs · Sandbox comparison ${mixed?'· mixed forecast versions':''}</h3><div class="result-grid"><div><small>Full payout chance</small><strong>${pct(risk.allWin)}</strong><span>All legs win</span></div><div><small>Multiplied price</small><strong>${num(risk.decimal,2)}</strong><span>Not an offered book quote</span></div><div><small>Lose the stake</small><strong>${pct(risk.loss)}</strong><span>$${num(stake,2)} at risk</span></div><div><small>Expected net per $100</small><strong>${netDollars(risk.ev*100)}</strong><span>${netDollars(stake*risk.ev)} on a $${num(stake,0)} stake</span></div><div><small>Reduced payout</small><strong>${pct(risk.reducedPayout)}</strong><span>At least one push, some wins</span></div><div><small>All legs push</small><strong>${pct(risk.allPush)}</strong><span>Full stake refund</span></div></div><p>These figures assume cross-game independence. The stake-profit probability is ${pct(risk.profit)} including reduced payouts. A pushed leg settles at decimal 1.00; the remaining leg prices are multiplied. Correlation, promotional rules, voids and an actual book parlay quote can change this. Every leg retains its own frozen price and forecast version. ${mixed?'Mixed versions are explicitly combined; they do not represent a single validated model.':''}</p></div>`;
}
$('#add-leg').addEventListener('click',()=>{
  if(!state.quote) return;
  try {
    const next=[...state.legs,{...state.quote}];
    evaluateParlay(next);
    if(next.length>6) throw new Error('Keep this research parlay to six different games.');
    state.legs=next;$('#parlay-message').textContent='Leg added to the sandbox.';renderParlay();
  } catch(error) {$('#parlay-message').textContent=error.message;}
});
$('#parlay-legs').addEventListener('click',event=>{const button=event.target.closest('[data-remove]');if(button){state.legs.splice(Number(button.dataset.remove),1);$('#parlay-message').textContent='Leg removed.';renderParlay();}});
$('#parlay-stake').addEventListener('input',()=>renderParlay());
$('#game-list').addEventListener('click',event=>{const button=event.target.closest('[data-game]');if(button){invalidatePrice();state.gameId=button.dataset.game;render();$('#game-list [aria-pressed=true]').focus();}});
document.querySelectorAll('[data-date]').forEach(button => button.addEventListener('click', () => {
  invalidatePrice();
  state.date = button.dataset.date;
  state.gameId = null;
  render();
  void loadPublishedUpdates(state.date);
  if (picksPreset.value === 'spread') void refreshSpreadQuotes();
}));
try {
  const response=await fetch('data/games.json',{cache:'no-store'});
  if (!response.ok) throw new Error('No generated snapshot is available.');
  state.data=await response.json();
  try {const v2Response=await fetch('data/v2.json',{cache:'no-store'}); if(v2Response.ok) state.v2=await v2Response.json();} catch {}
  state.v3 = await import('./v3.mjs').catch(() => null);
  if (!Array.isArray(state.data.games)) throw new Error('The snapshot has no game collection.');
  if (picksPreset.value === 'spread' && !dates.includes(params.get('date'))) {
    state.date = dates.find(date => slateGames(date).some(game => spreadPregame(game))) ?? state.date;
  }
  render();
  void loadPublishedUpdates(state.date);
  if (picksPreset.value === 'spread') void refreshSpreadQuotes();
  void fetch('data/picks-schedule.json').then(async response => {
    if (!response.ok) return;
    state.picksSchedule = await response.json();
    renderPicks(slateGames(state.date));
  }).catch(() => {});
  const report=await fetch('data/forecasts.html',{method:'HEAD'});
  if(report.ok) $('#report-link').href='data/forecasts.html';
} catch(error) {
  $('#data-error').hidden=false;
  $('#data-error').innerHTML=`${esc(error.message)} <a href="data/">Open reproduction instructions</a> or <a href="experiments/index.html">use the self-contained notebooks</a>.`;
  $('#picks-summary').textContent = 'Saved slate unavailable.';
  $('#game-list').innerHTML='<p class="empty-state">Snapshot unavailable. Use the report and notebooks above.</p>';
  $('#decision-summary').innerHTML='<div class="decision-status">Forecast unavailable</div><div><h2>Forecast data unavailable.</h2><p>No estimates or picks are invented. Open the data instructions to generate the local snapshot.</p></div>';
}
