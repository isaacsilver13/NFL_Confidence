"""Dead-man's switch for scheduled jobs: healthchecks.io emails the owner when a ping reports a
failure or stops arriving. Does nothing until HEALTHCHECKS_PING_KEY is set."""

import logging
import urllib.request

logger = logging.getLogger(__name__)


def ping(key: str | None, slug: str, ok: bool) -> None:
    if not key:
        return
    url = f"https://hc-ping.com/{key.strip()}/{slug}{'' if ok else '/fail'}?create=1"
    try:
        urllib.request.urlopen(url, timeout=5).close()
    except Exception as error:  # a monitoring outage must never fail the job
        # the type only: the message can carry the URL, and the URL carries the key
        logger.warning("healthchecks ping for %s failed: %s", slug, type(error).__name__)
