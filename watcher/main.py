"""One watch cycle: fetch everything, detect, alert, save state.

Usage:  python -m watcher.main          # normal run
        python -m watcher.main --test   # send a test push and exit
"""
import json
import logging
import pathlib
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import yaml

from . import notify, sources
from .detect import detect, new_state

ROOT = pathlib.Path(__file__).resolve().parent.parent
STATE = ROOT / "state" / "state.json"
FEED = ROOT / "state" / "latest_alerts.md"
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
log = logging.getLogger("main")


def load_state():
    try:
        return json.loads(STATE.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        log.info("no usable state; starting fresh baseline (no alerts this run)")
        return new_state()


def fetch_all(cfg):
    jobs = []
    for sub in cfg.get("subreddits", []):
        tag = "looksmaxxing" if "looksmax" in sub.lower() else ""
        jobs.append((sources.reddit, (sub, tag)))
    queries = list(cfg.get("watchlist", [])) + list(cfg.get("topics", {}).get("looksmaxxing", []))[:6]
    custom = cfg.get("news_queries") or {}
    jobs += [(sources.google_news, (custom.get(q, f'"{q}"'),)) for q in queries]
    jobs += [(sources.polymarket_markets, ()), (sources.kalshi_markets, ())]
    with ThreadPoolExecutor(max_workers=8) as ex:
        results = list(ex.map(lambda j: (j[0].__name__, j[1], j[0](*j[1])), jobs))
    items = []
    for name, args, got in results:
        log.info("%-20s %-28s %d items", name, ",".join(map(str, args))[:28], len(got))
        items.extend(got)
    return items


def write_feed(state):
    lines = ["# Latest Trend Radar alerts", "", f"_Updated {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime())}_", ""]
    for a in reversed(state["alerts"][-100:]):
        when = time.strftime("%b %d %H:%M UTC", time.gmtime(a["ts"]))
        link = f" — [link]({a['url']})" if a.get("url") else ""
        lines.append(f"- **{when}** · {a['title']} — {a['body']}{link}")
    FEED.write_text("\n".join(lines) + "\n")


def main(argv):
    if "--test" in argv:
        ok = notify.send({"kind": "test", "title": "✅ Trend Radar is connected",
                          "body": "You'll get alerts here when something big happens.", "url": ""})
        sys.exit(0 if ok else 1)
    cfg = yaml.safe_load((ROOT / "config.yaml").read_text())
    state = load_state()
    items = fetch_all(cfg)
    alerts, state = detect(items, state, cfg, time.time())
    log.info("%d items, %d alerts", len(items), len(alerts))
    notify.send_all(alerts)
    STATE.parent.mkdir(exist_ok=True)
    STATE.write_text(json.dumps(state, separators=(",", ":")))
    write_feed(state)


if __name__ == "__main__":
    main(sys.argv[1:])
