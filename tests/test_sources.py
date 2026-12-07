import requests
from watcher import sources


def test_source_failure_isolated(monkeypatch):
    def boom(*a, **k):
        raise requests.ConnectionError("down")
    monkeypatch.setattr(sources.SESSION, "get", boom)
    assert sources.reddit("looksmaxxing") == []
    assert sources.polymarket_markets() == []
    assert sources.kalshi_markets() == []
    assert sources.google_news("mewing") == []


def test_reddit_parses(monkeypatch):
    class R:
        status_code = 200
        def raise_for_status(self): pass
        def json(self):
            return {"data": {"children": [{"data": {"id": "a1", "title": "Mewing works?", "permalink": "/r/x/a1", "created_utc": 1.0, "score": 42}}]}}
    monkeypatch.setattr(sources.SESSION, "get", lambda *a, **k: R())
    [it] = sources.reddit("looksmaxxing")
    assert (it.id, it.score, it.kind, it.url) == ("reddit:a1", 42, "post", "https://www.reddit.com/r/x/a1")


def test_polymarket_parses(monkeypatch):
    class R:
        def raise_for_status(self): pass
        def json(self):
            return [{"id": "9", "question": "Will X happen?", "slug": "will-x", "outcomePrices": "[\"0.37\", \"0.63\"]"}]
    monkeypatch.setattr(sources.SESSION, "get", lambda *a, **k: R())
    [it] = sources.polymarket_markets()
    assert (it.id, it.price, it.url) == ("pm:9", 0.37, "https://polymarket.com/market/will-x")
