"""Resolve Instagram posts to direct CDN media via the kkinstagram redirect service.

kkinstagram is a pure redirector: GET /reel/<shortcode> answers 302 with a
Location on Instagram's own CDN. It serves no HTML and no metadata, so
responses are metadata-light by design: no author, caption, or thumbnail
(owner-accepted). Carousels resolve to their first item only (the service has
no index syntax; verified 2026-07-29). Media is progressive (single file) and
the CDN allows cross-origin fetches, so the browser downloads directly and
/api/proxy is only a fallback. CDN URLs are signed with a short expiry, so
resolve.py caches instagram with a reduced TTL. Single volunteer-run
dependency, like tikwm; a fallback fixer can slot in here later (mirrors
fxtwitter -> vxtwitter). kkinstagram gates the media redirect on embed-crawler
user agents, so the UA carries the Discordbot token alongside our own identity;
if resolves start failing with upstream_error, check this gate first. A bounce
back to the post's own instagram.com page instead of a CDN Location means the
post is gone, so that shape maps to not_found (verified 2026-09-06). kkinstagram
answers the first request for a post it cannot serve with a slow 504 and caches the
real answer, so a 504 is asked once more straight away (verified 2026-12-02).
"""
import logging
from urllib.parse import urlparse

import httpx

from .efg import duration_from_efg
from .errors import NOT_FOUND, UPSTREAM, AppError, app_error
from .schemas import MediaItem, ResolveResponse, Variant

logger = logging.getLogger("savevidai.instagram")

_FIXER = "https://kkinstagram.com"
# The Discordbot token is load-bearing: kkinstagram serves the media 302 only to
# embed-crawler UAs and 301s everything else to an "open in app" page (verified
# live 2026-07-29). Our own name and contact URL stay in the string.
_UA = "SaveVidAI/1.0 (compatible; Discordbot/2.0; +https://savevidai.israfill.dev)"
# Registrable suffixes the redirect may land on (scontent*.cdninstagram.com,
# scontent*.fbcdn.net). NOTE: this tuple feeds the /api/proxy SSRF allowlist,
# so widening it widens what the proxy will fetch on the server's behalf -
# change with care.
INSTAGRAM_MEDIA_HOSTS = ("cdninstagram.com", "fbcdn.net")
# Instagram's own site (not its CDN). kkinstagram answers a removed post with a
# 302 back to the post's own instagram.com URL instead of a CDN Location
# (verified live 2026-09-06 against two removed reels). The first request for such
# a post is a slow 504 and only the next one bounces (verified 2026-12-02), which is
# why extract_instagram asks once more after a 504; a second 504 stays
# upstream_error. This tuple is NOT part of the /api/proxy allowlist and must
# never be merged into INSTAGRAM_MEDIA_HOSTS.
_INSTAGRAM_SITE_HOSTS = ("instagram.com",)

_IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp")
_REDIRECTS = (301, 302, 303, 307, 308)


def extract_instagram(shortcode: str) -> ResolveResponse:
    resp = _ask(shortcode)
    if resp.status_code == 504:
        # kkinstagram's cold miss: a post it has not seen and cannot serve gets a slow
        # 504 while it caches the real answer, so asking once more at once returns that
        # answer in about 0.1s (the bounce for a removed post, or the media for a live
        # post whose 504 was transient). Verified live 2026-12-02. Only once, only 504.
        resp = _ask(shortcode)
    return _map_guarded(shortcode, resp.status_code, resp.headers.get("location"))


def _ask(shortcode: str) -> httpx.Response:
    try:
        return httpx.get(f"{_FIXER}/reel/{shortcode}", headers={"User-Agent": _UA},
                         timeout=12.0, follow_redirects=False)
    except httpx.HTTPError as exc:
        logger.warning("instagram fetch failed for %s: %r", shortcode, exc)
        raise app_error(UPSTREAM) from exc


def _map_guarded(shortcode: str, status: int, location: str | None) -> ResolveResponse:
    """Run the mapper over untrusted upstream output; any shape we didn't
    anticipate becomes a clean upstream_error instead of an unhandled 500
    (mirrors extractor/tiktok)."""
    try:
        return map_instagram(shortcode, status, location)
    except AppError:
        raise
    except Exception as exc:
        logger.warning("instagram mapping failed for %s: %r", shortcode, exc)
        raise app_error(UPSTREAM) from exc


def _allowed_media_url(url: str) -> bool:
    """Boundary-safe suffix match, never substring (mirrors proxy.py), so a
    hijacked fixer redirecting off-CDN can never mint a download link."""
    if not url.startswith("https://"):
        return False
    host = (urlparse(url).hostname or "").lower()
    return any(host == d or host.endswith("." + d) for d in INSTAGRAM_MEDIA_HOSTS)


def _is_own_post_page(shortcode: str, url: str) -> bool:
    """True when url is the shortcode's own page on instagram.com, which is how
    kkinstagram reports a removed post. Host matching is exact or boundary-safe
    dot-suffix, never substring (mirrors _allowed_media_url), and the shortcode
    has to be a whole path segment, so login walls and other posts do not
    qualify. No scheme check: this classifies a redirect we never fetch."""
    parts = urlparse(url)
    host = (parts.hostname or "").lower()
    if not any(host == d or host.endswith("." + d) for d in _INSTAGRAM_SITE_HOSTS):
        return False
    return shortcode in parts.path.split("/")


def map_instagram(shortcode: str, status: int, location: str | None) -> ResolveResponse:
    if status == 404:
        raise app_error(NOT_FOUND)
    if status not in _REDIRECTS or not location:
        raise app_error(UPSTREAM)
    if not _allowed_media_url(location):
        if _is_own_post_page(shortcode, location):
            logger.info("instagram bounced %s back to its own page (removed?)", shortcode)
            raise app_error(NOT_FOUND)
        logger.warning("instagram redirect to disallowed host for %s", shortcode)
        raise app_error(UPSTREAM)
    path = urlparse(location).path.lower()
    if path.endswith(_IMAGE_EXTS):
        kind, label, duration = "image", "photo", None
    elif path.endswith(".gif"):
        kind, label, duration = "gif", "gif", None
    else:
        kind, label, duration = "video", "hd", duration_from_efg(location)
    return ResolveResponse(
        id=shortcode,
        author="Instagram",
        handle=shortcode,
        avatar_url=None,
        text="",
        items=[MediaItem(index=1, kind=kind, thumbnail=None, duration_seconds=duration,
                         variants=[Variant(label=label, url=location)])],
    )
