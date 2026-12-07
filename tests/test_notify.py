from watcher import notify


def test_send_all_caps_and_summarizes(monkeypatch):
    sent = []
    monkeypatch.setattr(notify, "send", lambda a, topic=None: sent.append(a["title"]) or True)
    notify.send_all([{"title": f"a{i}", "body": "", "url": ""} for i in range(9)])
    assert sent[:4] == ["a0", "a1", "a2", "a3"]
    assert sent[4] == "…and 5 more alerts" and len(sent) == 5


def test_send_all_small_batch_sends_everything(monkeypatch):
    sent = []
    monkeypatch.setattr(notify, "send", lambda a, topic=None: sent.append(a["title"]) or True)
    notify.send_all([{"title": f"a{i}", "body": "", "url": ""} for i in range(5)])
    assert sent == ["a0", "a1", "a2", "a3", "a4"]
