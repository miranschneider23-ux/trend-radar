# Trend Radar

Free, always-on alerts for internet trends (looksmaxxing, influencer and creator culture), a political watchlist, and matching Polymarket and Kalshi markets.

- **Watcher:** GitHub Actions runs `watcher/` about every 5 minutes (GitHub's timing is best effort: expect 5–20 minutes between runs). It pushes to your phone through [ntfy](https://ntfy.sh).
- **Digests:** a scheduled Claude task reads `state/latest_alerts.md` 3x a day and sends predictions by push + email.

## What triggers an alert
- A watchlist name or topic term gets ≥3x its normal mentions in an hour (at least 5 mentions).
- A new Polymarket or Kalshi market mentions a tracked name or term.
- A tracked market moves ≥10 points within an hour.
- A Reddit post on a tracked topic hits 500+ upvotes within 6 hours.

Tune all of these in `config.yaml`. That's also where you add or remove names, terms and subreddits.

## Setup (one time)
1. Install the **ntfy** app and subscribe to your private topic name.
2. In the repo: Settings → Secrets and variables → Actions → New secret, `NTFY_TOPIC` = that topic name.
3. Actions tab → "watch" → Run workflow → tick "Send a test push only". Your phone should buzz.
4. Run it once more without the tick. The first run only learns the baseline, so it sends no alerts.

## Pause it
Actions → watch → "…" → Disable workflow.
