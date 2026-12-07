import time
from watcher.models import Item
from watcher.detect import detect, match_terms, new_state

NOW = 1_800_000_000.0
CFG = {
    "watchlist": ["Brandon Gill", "Nick Fuentes", "Clavicular"],
    "topics": {"looksmaxxing": ["looksmaxxing", "mogging"]},
    "rules": {
        "spike_multiplier": 3.0, "spike_min_mentions": 5,
        "odds_move_points": 10, "odds_window_minutes": 60,
        "fast_post_score": 500, "fast_post_max_age_hours": 6,
    },
}


def post(i, title, ts=NOW - 60, score=10):
    return Item(source="reddit", id=f"p{i}", title=title, url=f"https://x/{i}", ts=ts, score=score, kind="post")


def market(mid, title, price):
    return Item(source="polymarket", id=mid, title=title, url=f"https://pm/{mid}", ts=NOW, score=0, kind="market", price=price)


def initialized():
    s = new_state()
    s["initialized"] = True
    return s


def test_full_name_matching():
    assert match_terms("Rep. Brandon Gill says", CFG) == {"Brandon Gill"}
    assert match_terms("Vince Gill concert tonight", CFG) == set()
    assert match_terms("Clavicular mogging again", CFG) == {"Clavicular", "mogging"}


def test_first_run_no_alerts():
    items = [post(i, "Nick Fuentes clip", score=9999) for i in range(20)] + [market("m1", "Will Nick Fuentes be banned?", 0.4)]
    alerts, state = detect(items, new_state(), CFG, NOW)
    assert alerts == []
    assert state["initialized"] is True
    assert "m1" in state["known_markets"]


def test_spike_3x():
    s = initialized()
    s["mentions"]["Nick Fuentes"] = [[NOW - 3600 * h, 1] for h in range(1, 6)]
    items = [post(i, f"Nick Fuentes news {i}") for i in range(6)]
    alerts, _ = detect(items, s, CFG, NOW)
    assert [a["kind"] for a in alerts] == ["spike"]
    assert "Nick Fuentes" in alerts[0]["title"]


def test_no_spike_below_minimum():
    s = initialized()
    s["mentions"]["Nick Fuentes"] = [[NOW - 3600 * h, 0] for h in range(1, 6)]
    alerts, _ = detect([post(i, "Nick Fuentes") for i in range(4)], s, CFG, NOW)
    assert alerts == []


def test_new_market_match():
    s = initialized()
    items = [market("m2", "Will Clavicular hit 1M followers?", 0.3), market("m3", "Fed rate cut?", 0.5)]
    alerts, state = detect(items, s, CFG, NOW)
    assert [a["kind"] for a in alerts] == ["new_market"]
    assert alerts[0]["url"] == "https://pm/m2"
    assert {"m2", "m3"} <= set(state["known_markets"])


def test_odds_move_10pts():
    s = initialized()
    s["known_markets"] = ["m4"]
    s["markets"]["m4"] = [[NOW - 1800, 0.20]]
    alerts, _ = detect([market("m4", "Brandon Gill reelected?", 0.35)], s, CFG, NOW)
    assert [a["kind"] for a in alerts] == ["odds_move"]
    assert "20%" in alerts[0]["body"] and "35%" in alerts[0]["body"]


def test_odds_move_ignores_old_prices():
    s = initialized()
    s["known_markets"] = ["m4"]
    s["markets"]["m4"] = [[NOW - 7200, 0.20]]
    alerts, _ = detect([market("m4", "Brandon Gill reelected?", 0.35)], s, CFG, NOW)
    assert alerts == []


def test_fast_post():
    s = initialized()
    alerts, _ = detect([post(1, "new mogging trend", score=800, ts=NOW - 3600)], s, CFG, NOW)
    assert [a["kind"] for a in alerts] == ["fast_post"]


def test_dedupe():
    s = initialized()
    items = [post(1, "new mogging trend", score=800, ts=NOW - 3600)]
    a1, s = detect(items, s, CFG, NOW)
    a2, s = detect(items, s, CFG, NOW + 300)
    assert len(a1) == 1 and a2 == []


def test_alert_log_trimmed_to_30_days():
    s = initialized()
    s["alerts"] = [{"ts": NOW - 31 * 86400, "kind": "x", "title": "old", "body": "", "url": ""}]
    _, s = detect([], s, CFG, NOW)
    assert s["alerts"] == []
