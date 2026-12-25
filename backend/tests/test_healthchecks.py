import io

from app.core import healthchecks


def test_ping_needs_a_key_marks_failures_and_never_raises(monkeypatch) -> None:
    urls = []

    def fake_urlopen(url, timeout):
        urls.append(url)
        return io.BytesIO()

    monkeypatch.setattr(healthchecks.urllib.request, "urlopen", fake_urlopen)
    healthchecks.ping(None, "job", True)
    healthchecks.ping("key", "job", True)
    healthchecks.ping("key", "job", False)
    assert urls == [
        "https://hc-ping.com/key/job?create=1",
        "https://hc-ping.com/key/job/fail?create=1",
    ]

    def down(url, timeout):
        raise OSError(url)

    monkeypatch.setattr(healthchecks.urllib.request, "urlopen", down)
    healthchecks.ping("key", "job", True)
