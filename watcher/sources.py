"""Fetchers. Each returns list[Item] and never raises: a broken source just returns []."""
import json
import logging
import time
import urllib.parse

import feedparser
import requests

from .models import Item

log = logging.getLogger("sources")
SESSION = requests.Session()
SESSION.headers["User-Agent"] = "trend-radar/0.1 (personal alert bot)"
TIMEOUT = 15


def _safe(fn):
    def wrapper(*a, **k):
        try:
            return fn(*a, **k)
        except Exception as e:  # noqa: BLE001 - one source must never kill the run
            log.warning("source %s%s failed: %s", fn.__name__, a, e)
            return []
    wrapper.__name__ = fn.__name__
    return wrapper


@_safe
def reddit(sub: str, tag: str = "") -> list[Item]:
    """New posts (for mention counts) + hot posts (for things taking off), merged by id."""
    seen, out = set(), []
    for listing in ("new", "hot"):
        r = SESSION.get(f"https://www.reddit.com/r/{sub}/{listing}.json?limit=50", timeout=TIMEOUT)
        r.raise_for_status()
        for c in r.json()["data"]["children"]:
            d = c["data"]
            if d["id"] in seen:
                continue
            seen.add(d["id"])
            out.append(Item("reddit", f"reddit:{d['id']}", d.get("title", ""),
                            "https://www.reddit.com" + d.get("permalink", ""),
                            float(d.get("created_utc", 0)), int(d.get("score", 0)), "post", tag=tag))
    return out


def _rss(url, source, kind, prefix):
    resp = SESSION.get(url, timeout=TIMEOUT)
    resp.raise_for_status()
    feed = feedparser.parse(resp.content)
    out = []
    for e in feed.entries:
        t = e.get("published_parsed") or e.get("updated_parsed")
        ts = time.mktime(t) - time.timezone if t else time.time()
        out.append(Item(source, f"{prefix}:{e.get('id') or e.get('link')}", e.get("title", ""),
                        e.get("link", ""), ts, 0, kind))
    return out


@_safe
def google_news(query: str) -> list[Item]:
    q = urllib.parse.quote(f'"{query}" when:1d')
    return _rss(f"https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en", "news", "news", "gn")


@_safe
def polymarket_markets() -> list[Item]:
    out = []
    for offset in (0, 500):
        r = SESSION.get("https://gamma-api.polymarket.com/markets",
                        params={"active": "true", "closed": "false", "limit": 500, "offset": offset,
                                "order": "volume24hr", "ascending": "false"}, timeout=TIMEOUT)
        r.raise_for_status()
        page = r.json()
        for m in page:
            try:
                price = float(json.loads(m.get("outcomePrices") or "[]")[0])
            except (ValueError, IndexError, TypeError):
                price = None
            out.append(Item("polymarket", f"pm:{m['id']}", m.get("question", ""),
                            f"https://polymarket.com/market/{m.get('slug', '')}", time.time(), 0, "market", price))
        if len(page) < 500:
            break
    return out


@_safe
def kalshi_markets() -> list[Item]:
    out, cursor = [], None
    for _ in range(5):
        params = {"limit": 1000, "status": "open"}
        if cursor:
            params["cursor"] = cursor
        r = SESSION.get("https://api.elections.kalshi.com/trade-api/v2/markets", params=params, timeout=TIMEOUT)
        r.raise_for_status()
        data = r.json()
        for m in data.get("markets", []):
            bid = m.get("yes_bid") or m.get("last_price")
            price = bid / 100 if isinstance(bid, (int, float)) else None
            title = " ".join(x for x in (m.get("title"), m.get("subtitle") or m.get("yes_sub_title")) if x)
            out.append(Item("kalshi", f"k:{m['ticker']}", title,
                            f"https://kalshi.com/markets/{m.get('event_ticker', m['ticker']).lower()}",
                            time.time(), 0, "market", price))
        cursor = data.get("cursor")
        if not cursor:
            break
    return out
