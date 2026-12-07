"""Push alerts to your phone through ntfy (free, no account)."""
import logging
import os

import requests

log = logging.getLogger("notify")
MAX_PER_RUN = 5


def send(alert: dict, topic: str | None = None) -> bool:
    topic = topic or os.environ.get("NTFY_TOPIC")
    if not topic:
        log.warning("NTFY_TOPIC not set; would have sent: %s", alert["title"])
        return False
    body = {"topic": topic, "title": alert["title"], "message": alert["body"] or alert["title"],
            "tags": [alert.get("kind", "alert")], "priority": 4}
    if alert.get("url"):
        body["click"] = alert["url"]
    try:
        requests.post("https://ntfy.sh/", json=body, timeout=15).raise_for_status()
        return True
    except requests.RequestException as e:
        log.warning("ntfy send failed: %s", e)
        return False


def send_all(alerts: list[dict]) -> None:
    head, rest = alerts[:MAX_PER_RUN - 1], alerts[MAX_PER_RUN - 1:]
    if len(rest) == 1:
        head, rest = alerts, []
    for a in head:
        send(a)
    if rest:
        send({"kind": "summary", "title": f"…and {len(rest)} more alerts",
              "body": "; ".join(a["title"] for a in rest)[:900], "url": ""})
