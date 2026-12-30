# Degen Bets

Degen Bets is an NBA forecast lab. Explore paired simulated scores, compare a sportsbook price with its break-even rate, and try a strategy across a saved slate. The December 30–31, 2026 forecasts contain 5,000 paired score draws per game. Forecasts and strategy simulations are research examples.

## Run locally

Use Node 22.12 or later. Run `npm ci`, `npm test`, and `npm run preview`. Open the origin printed by the preview command. The preview fetches the same public ESPN sources as the deployable API and saves refreshes under `DEGEN_PREVIEW_STORE`, which defaults to a temporary-directory location.

## GitHub, Netlify and Binder

The release is prepared for `RyanHJS/degen-bets-public` on `main`. Netlify uses `netlify.toml` to publish `board/` and mount the data function. The function uses the site's Netlify Blobs store. Refresh requires network access to ESPN. The initial site includes the saved forecasts and final scores and can display them with static hosting alone.

The notebook index links to previews, downloads and Binder. Binder installs Python, JupyterLab, the plotting packages, and Node using `binder/environment.yml`. To run locally, extract the notebook bundle or use the release tree and follow `board/experiments/README.md`. From that environment, run `python scripts/execute-notebooks.py` to regenerate the HTML previews.

## Manual updates

The Game Board can refresh ESPN injury reports and DraftKings quotes listed by ESPN for the saved slate. The rotation forecasts use the saved official-report inputs. A fresh sportsbook quote can feed V3 and the Price and Strategy labs while the matchup remains pregame. Capture time records retrieval time. ESPN does not provide the exact time DraftKings updated the price. If data is missing, use the saved data or enter a price manually.

The Final Scores page stores verified ESPN finals under game IDs and keeps the first capture timestamp. It starts with the nine completed games of December 29, 2026. It accepts a saved slate date or one of the last eight NBA calendar dates. Open the results notebook to read the release snapshot or send the same manual request to a running site.

| Endpoint | GET | POST |
| --- | --- | --- |
| `/api/history` | Stored finals, optionally filtered by date | Retrieve and save verified finals |
| `/api/injuries` | Saved ESPN availability report | Refresh availability for a saved slate |
| `/api/sportsbook` | Saved DraftKings quote captures | Refresh pregame quotes for a saved slate |

Use `?date=YYYY-MM-DD`. POST has an empty body. The service fetches upstream data itself and saves normalized records. Scheduled jobs and full automated historical backfill are deferred.
