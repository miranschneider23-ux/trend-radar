"""Turn fetched items + saved state into alerts. Pure logic, no network."""
import re
from functools import lru_cache

HOUR = 3600
SPIKE_COOLDOWN = 6 * HOUR
ODDS_COOLDOWN = 2 * HOUR


def new_state() -> dict:
    return {"initialized": False, "mentions": {}, "seen": {}, "markets": {},
            "known_markets": [], "alerts": []}


def _terms(cfg) -> list[str]:
    out = list(cfg.get("watchlist", []))
    for words in cfg.get("topics", {}).values():
        out.extend(words)
    return out


@lru_cache(maxsize=512)
def _rx(term: str):
    return re.compile(r"(?<![\w])" + re.escape(term) + r"(?![\w])", re.I)


def match_terms(text: str, cfg) -> set[str]:
    return {t for t in _terms(cfg) if _rx(t).search(text or "")}


def _topic_of(term, cfg):
    for topic, words in cfg.get("topics", {}).items():
        if term in words:
            return topic
    return "watchlist"


def _cooling(state, key, now, cooldown=None):
    last = state["seen"].get(key)
    if last is None:
        return False
    return cooldown is None or now - last < cooldown


def detect(items, state, cfg, now):
    r = cfg["rules"]
    first_run = not state.get("initialized")
    alerts = []

    def fire(key, kind, title, body, url, cooldown=None):
        if _cooling(state, key, now, cooldown):
            return
        state["seen"][key] = now
        if not first_run:
            alerts.append({"ts": now, "kind": kind, "title": title, "body": body, "url": url})

    # --- mention spikes (non-market items published in the last hour)
    counts, example = {}, {}
    for it in items:
        if it.kind == "market" or now - it.ts > HOUR:
            continue
        terms = match_terms(it.title, cfg)
        if it.tag:
            terms.add(it.tag)
        for t in terms:
            counts[t] = counts.get(t, 0) + 1
            example.setdefault(t, it)
    for term in set(counts) | set(state["mentions"]):
        hist = [h for h in state["mentions"].get(term, []) if now - h[0] <= 24 * HOUR]
        c = counts.get(term, 0)
        if len(hist) >= 3 and c >= r["spike_min_mentions"]:
            avg = sum(h[1] for h in hist) / len(hist)
            if c >= r["spike_multiplier"] * max(avg, 1):
                ex = example[term]
                fire(f"spike:{term}", "spike", f"🔥 {term} is spiking",
                     f"{c} mentions in the last hour (normal ≈{avg:.1f}). e.g. “{ex.title[:120]}”",
                     ex.url, SPIKE_COOLDOWN)
        hist.append([now, c])
        state["mentions"][term] = hist[-300:]

    # --- markets
    known = set(state["known_markets"])
    win = r["odds_window_minutes"] * 60
    for it in items:
        if it.kind != "market":
            continue
        terms = match_terms(it.title, cfg)
        if it.id not in known and terms:
            price = f" — now {it.price:.0%} YES" if it.price is not None else ""
            fire(f"market:{it.id}", "new_market", f"📈 New market: {it.title[:90]}",
                 f"Matches {', '.join(sorted(terms))}{price}", it.url)
        known.add(it.id)
        if it.price is None or not terms:
            continue
        hist = [h for h in state["markets"].get(it.id, []) if now - h[0] <= win]
        if hist:
            old = hist[0][1]
            if abs(it.price - old) * 100 >= r["odds_move_points"]:
                arrow = "⬆️" if it.price > old else "⬇️"
                fire(f"odds:{it.id}", "odds_move", f"{arrow} Odds moving: {it.title[:90]}",
                     f"{old:.0%} → {it.price:.0%} in under {r['odds_window_minutes']} min", it.url, ODDS_COOLDOWN)
        hist.append([now, it.price])
        state["markets"][it.id] = hist
    state["known_markets"] = sorted(known)

    # --- fast-rising posts/videos
    for it in items:
        if it.kind == "market" or it.score < r["fast_post_score"]:
            continue
        if now - it.ts > r["fast_post_max_age_hours"] * HOUR:
            continue
        terms = match_terms(it.title, cfg) | ({it.tag} if it.tag else set())
        if terms:
            fire(f"post:{it.id}", "fast_post", f"🚀 Taking off: {it.title[:90]}",
                 f"{it.score:,} upvotes in {(now - it.ts) / HOUR:.0f}h · {', '.join(sorted(terms))}", it.url)

    # --- housekeeping
    state["seen"] = {k: v for k, v in state["seen"].items() if now - v <= 7 * 86400}
    state["markets"] = {k: v for k, v in state["markets"].items() if v and now - v[-1][0] <= 2 * 86400}
    state["alerts"] = [a for a in state["alerts"] if now - a["ts"] <= 30 * 86400] + alerts
    state["initialized"] = True
    return alerts, state
