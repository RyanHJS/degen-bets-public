import {boardData} from './public-data.mjs';

const rows = document.querySelector('#results');
const status = document.querySelector('#history-status');
const date = document.querySelector('#result-date');
date.value = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', dateStyle: 'short'}).format(new Date());

function show(results) {
  rows.replaceChildren(...results.map(game => {
    const row = document.createElement('tr');
    for (const value of [game.date, game.away, game.home, game.awayScore + '–' + game.homeScore, game.capturedAt]) {
      row.insertCell().textContent = value;
    }
    return row;
  }));
}
try {
  const {results} = await boardData('history');
  show(results);
  status.textContent = results.length + ' verified finals.';
} catch {
  const response = await fetch('data/history.json');
  if (response.ok) show(await response.json());
  status.textContent = 'Showing the release snapshot. Live result storage is unavailable.';
}
document.querySelector('#refresh-results').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    const {results} = await boardData('history', date.value, 'POST');
    const all = await boardData('history');
    show(all.results);
    status.textContent = results.length + ' verified finals on ' + date.value + '.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
