"""Range analytics for the admin dashboard.

Every window bound is computed in Python from an injected `now` and the
owner's tz offset, then handed to SQLite as bound `ts >= ? AND ts < ?`
parameters in the stored UTC text format. Nothing here calls the database
clock: the same `now` always gives the same numbers, which is what makes the
report testable with a fixed clock and lets `idx_events_ts` serve every range.

Local-time grouping (days, hours) uses `datetime(ts, '<+/-N minutes>')` with
the validated integer offset inlined, as the old stats module did.

The report's success and failure numbers count people, not lookups: each
visitor-day (local day plus the daily visitor hash, the funnel's unit) counts
once, so one visitor retrying dead links cannot make a platform look broken.
Activity numbers (page views, fetches, downloads, hours, fetches in the last
hour) stay event counts.
"""
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from .store import Store

RANGES = {"today": 1, "7d": 7, "30d": 30, "90d": 90}
DEFAULT_RANGE = "7d"
PLATFORMS = ("twitter", "tiktok", "reddit", "instagram", "facebook")
# A visitor-day that hit several failures lands on the first of them in this
# order: our side first, then the post, then the link. An outcome not listed
# here ranks after all of these, by name.
FAILURE_ORDER: tuple[str, ...] = (
    "upstream_error",
    "not_found",
    "private_or_restricted",
    "no_video",
    "unsupported_post",
    "not_configured",
    "invalid_url",
)
# A failure is a fetch whose outcome is set and is not ok. A fetch with no
# outcome is neither a success nor a failure.
_FAILURE = "type='fetch' AND outcome IS NOT NULL AND outcome != 'ok'"
_TS_FORMAT = "%Y-%m-%d %H:%M:%S"
_MAX_TZ = 840  # +/- 14 hours

# Standard resolution ladder (pixel heights). fxtwitter and reddit emit the raw
# source height as the quality label (`{height}p`), so odd-aspect / portrait
# videos produce non-standard values like 1124p or 1054p that would otherwise
# each become their own row in the qualities panel. We snap each raw height to
# the nearest rung for display; named labels (hd/sd/photo/... from TikTok) are
# not heights and pass through untouched.
# Note: the label is the source HEIGHT, so tall portrait clips bias upward (a
# 720x1280 portrait video is height 1280 and snaps to 1440p, not 1080p). That is
# inherent to bucketing by height, not a snapping bug.
_TIER_LADDER = (144, 240, 360, 480, 720, 1080, 1440, 2160)
_HEIGHT_LABEL = re.compile(r"^(\d+)p$")


def _bucket_quality(label: str) -> str:
    """Snap a `{height}p` quality label to the nearest standard tier; return any
    non-height label (hd, sd, video, photo, album, sound, ...) unchanged. Exact
    midpoint ties resolve to the lower tier (the quality actually guaranteed)."""
    m = _HEIGHT_LABEL.match(label)
    if not m:
        return label
    h = int(m.group(1))
    # min() scans the ascending ladder and keeps the FIRST minimal difference,
    # so an exact tie lands on the lower rung.
    tier = min(_TIER_LADDER, key=lambda t: abs(t - h))
    return f"{tier}p"


def parse_tz(raw) -> int:
    """Validate the timezone offset (minutes east of UTC). Must be an integer in
    [-840, 840]; anything else raises ValueError (guards the SQL modifier)."""
    if raw is None or raw == "":
        raise ValueError("tz required")
    if isinstance(raw, float) and not raw.is_integer():
        # int(3.5) would silently truncate to 3 instead of rejecting; a real
        # (non-HTTP) caller could pass a fractional float directly.
        raise ValueError("tz must be an integer")
    try:
        tz = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError("tz must be an integer") from exc
    if tz < -_MAX_TZ or tz > _MAX_TZ:
        raise ValueError("tz out of range")
    return tz


def parse_range(raw: str | None) -> str:
    """An omitted or empty range means the default (7d); anything not in RANGES
    raises ValueError so the router can answer 422 bad_range."""
    if raw is None or raw == "":
        return DEFAULT_RANGE
    if raw not in RANGES:
        raise ValueError("bad range")
    return raw


def _tzmod(tz: int) -> str:
    # tz is a validated int, safe to inline into the SQLite datetime modifier.
    sign = "+" if tz >= 0 else "-"
    return f"{sign}{abs(tz)} minutes"


def _local(tz: int) -> str:
    return f"datetime(ts, '{_tzmod(tz)}')"


def _fmt(dt: datetime) -> str:
    return dt.strftime(_TS_FORMAT)


def _utc_text(local: datetime, tz: int) -> str:
    """A naive local wall-clock instant as stored UTC text."""
    return _fmt(local - timedelta(minutes=tz))


def _local_now(now: datetime, tz: int) -> datetime:
    """`now` (aware) as naive local wall time: L = now + tz minutes."""
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    return now.astimezone(UTC).replace(tzinfo=None) + timedelta(minutes=tz)


@dataclass(frozen=True)
class Window:
    """A half-open local-time window [start, end) and its UTC text bounds.

    `start` and `end` are naive local wall-clock datetimes; the SQL bounds are
    the same instants converted back to UTC text, so `ts >= start_utc AND
    ts < end_utc` selects exactly the events inside the local window."""

    start: datetime
    end: datetime
    tz: int

    @property
    def start_utc(self) -> str:
        return _utc_text(self.start, self.tz)

    @property
    def end_utc(self) -> str:
        return _utc_text(self.end, self.tz)

    @property
    def last_midnight_utc(self) -> str:
        """UTC text of local midnight on the window's last day: the complete
        days are [start, last midnight), the partial day is the rest."""
        midnight = self.end.replace(hour=0, minute=0, second=0, microsecond=0)
        return _utc_text(midnight, self.tz)

    @property
    def first_date(self) -> str:
        return self.start.date().isoformat()

    @property
    def last_date(self) -> str:
        return self.end.date().isoformat()


def windows(range_key: str, tz: int, now: datetime) -> tuple[Window, Window]:
    """Current and previous windows for a range (spec B2).

    With L = now + tz minutes and M0 = local midnight of L's date, the current
    window is local [M0 - (N-1) days, L) and the previous one is the current
    window shifted back by exactly N days: same length, same time-of-day cut."""
    n = RANGES[range_key]
    local_now = _local_now(now, tz)
    m0 = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
    current = Window(m0 - timedelta(days=n - 1), local_now, tz)
    previous = Window(current.start - timedelta(days=n), local_now - timedelta(days=n), tz)
    return current, previous


def has_previous(store: Store, previous: Window) -> bool:
    """True only when the oldest retained event is at or before the previous
    window's start, so a delta never compares against a half-covered period."""
    rows = store.query("SELECT MIN(ts) AS m FROM events", [])
    oldest = rows[0]["m"] if rows else None
    return oldest is not None and oldest <= previous.start_utc


# ---- totals ----------------------------------------------------------------

_COUNTS_SQL = (
    "SELECT "
    "COALESCE(SUM(CASE WHEN type='visit' THEN 1 ELSE 0 END), 0) AS page_views, "
    "COALESCE(SUM(CASE WHEN type='fetch' THEN 1 ELSE 0 END), 0) AS fetches, "
    "COALESCE(SUM(CASE WHEN type='download' THEN 1 ELSE 0 END), 0) AS downloads "
    "FROM events WHERE ts >= ? AND ts < ?"
)

_KINDS_SQL = (
    "SELECT "
    "COALESCE(SUM(CASE WHEN n > 0 THEN 1 ELSE 0 END), 0) AS new_visitors, "
    "COALESCE(SUM(CASE WHEN n = 0 AND r > 0 THEN 1 ELSE 0 END), 0) AS returning_visitors "
    "FROM (SELECT visitor, "
    "SUM(CASE WHEN visitor_kind='new' THEN 1 ELSE 0 END) AS n, "
    "SUM(CASE WHEN visitor_kind='returning' THEN 1 ELSE 0 END) AS r "
    "FROM events WHERE ts >= ? AND ts < ? AND type='visit' GROUP BY visitor)"
)


def _visitor_days(store: Store, tz: int, start_utc: str, end_utc: str) -> dict:
    """Visitor-day summary of a UTC text range: one row per distinct (local day,
    visitor) with what that person did that day, then nested counts. `visitors`
    is the sum over local days of COUNT(DISTINCT visitor); `downloaded` needs an
    ok fetch AND a download on the same visitor-day.

    `worked` counts visitor-days with an ok fetch and no failure, so every fetch
    that got an outcome was ok; `failed` those with at least one failure, ok
    fetches or not; `upstream` those with at least one upstream_error. A
    visitor-day whose fetches all lack an outcome is neither worked nor failed."""
    local = _local(tz)
    rows = store.query(
        "SELECT COUNT(*) AS visitors, "
        "COALESCE(SUM(f), 0) AS fetched, "
        "COALESCE(SUM(o), 0) AS got_result, "
        "COALESCE(SUM(CASE WHEN o = 1 AND d = 1 THEN 1 ELSE 0 END), 0) AS downloaded, "
        "COALESCE(SUM(CASE WHEN o = 1 AND x = 0 THEN 1 ELSE 0 END), 0) AS worked, "
        "COALESCE(SUM(x), 0) AS failed, "
        "COALESCE(SUM(u), 0) AS upstream "
        f"FROM (SELECT date({local}) AS day, visitor, "
        "MAX(CASE WHEN type='fetch' THEN 1 ELSE 0 END) AS f, "
        "MAX(CASE WHEN type='fetch' AND outcome='ok' THEN 1 ELSE 0 END) AS o, "
        "MAX(CASE WHEN type='download' THEN 1 ELSE 0 END) AS d, "
        f"MAX(CASE WHEN {_FAILURE} THEN 1 ELSE 0 END) AS x, "
        "MAX(CASE WHEN type='fetch' AND outcome='upstream_error' THEN 1 ELSE 0 END) AS u "
        "FROM events WHERE ts >= ? AND ts < ? GROUP BY day, visitor)",
        [start_utc, end_utc],
    )
    return rows[0]


def totals(store: Store, window: Window, n: int, days: dict | None = None) -> dict:
    """The totals block (spec B3) for one window. `n` is the range length in
    days: complete days are the N-1 before the partial last day (0 for today).
    `days` is this window's `_visitor_days` row when the caller already has it
    (compute_report shares the current window's row with the funnel).

    `worked_visitors`, `failed_visitors` and `upstream_visitors` are
    visitor-days from that row; `page_views`, `fetches` and `downloads` are
    event counts."""
    counts = store.query(_COUNTS_SQL, [window.start_utc, window.end_utc])[0]
    if days is None:
        days = _visitor_days(store, window.tz, window.start_utc, window.end_utc)
    kinds = store.query(_KINDS_SQL, [window.start_utc, window.end_utc])[0]
    complete_days = n - 1
    if complete_days:
        complete = _visitor_days(store, window.tz, window.start_utc, window.last_midnight_utc)
        complete_day_visitors = complete["visitors"]
    else:
        complete_day_visitors = 0
    return {
        "visitors": days["visitors"],
        "page_views": counts["page_views"],
        "fetches": counts["fetches"],
        "worked_visitors": days["worked"],
        "failed_visitors": days["failed"],
        "upstream_visitors": days["upstream"],
        "downloads": counts["downloads"],
        "downloaded_visitors": days["downloaded"],
        "new_visitors": kinds["new_visitors"],
        "returning_visitors": kinds["returning_visitors"],
        "complete_days": complete_days,
        "complete_day_visitors": complete_day_visitors,
    }


# ---- series ----------------------------------------------------------------

_SERIES_VALUES = (
    "COUNT(DISTINCT visitor) AS visitors, "
    "COALESCE(SUM(CASE WHEN type='fetch' THEN 1 ELSE 0 END), 0) AS fetches, "
    "COALESCE(SUM(CASE WHEN type='download' THEN 1 ELSE 0 END), 0) AS downloads, "
    f"COUNT(DISTINCT CASE WHEN {_FAILURE} THEN visitor END) AS failed_visitors"
)


def _zero_point() -> dict:
    return {"visitors": 0, "fetches": 0, "downloads": 0, "failed_visitors": 0}


def _point(row: dict) -> dict:
    return {
        "visitors": row["visitors"],
        "fetches": row["fetches"],
        "downloads": row["downloads"],
        "failed_visitors": row["failed_visitors"],
    }


def _daily_points(store: Store, window: Window) -> dict[str, dict]:
    local = _local(window.tz)
    rows = store.query(
        f"SELECT date({local}) AS key, {_SERIES_VALUES} "
        "FROM events WHERE ts >= ? AND ts < ? GROUP BY key",
        [window.start_utc, window.end_utc],
    )
    return {r["key"]: _point(r) for r in rows}


def _hourly_points(store: Store, window: Window) -> dict[int, dict]:
    local = _local(window.tz)
    rows = store.query(
        f"SELECT CAST(strftime('%H', {local}) AS INTEGER) AS key, {_SERIES_VALUES} "
        "FROM events WHERE ts >= ? AND ts < ? GROUP BY key",
        [window.start_utc, window.end_utc],
    )
    return {int(r["key"]): _point(r) for r in rows}


def series(store: Store, current: Window, previous: Window, n: int, bucket: str,
           with_previous: bool) -> list[dict]:
    """One row per bucket (spec B2 buckets). Hourly for today: integer keys
    0..23, null values after the current local hour in both series. Daily
    otherwise: N local dates oldest first, zero-filled; bucket i of the previous
    series is local day M0 - (2N-1) + i.

    `visitors` and `failed_visitors` count distinct visitors in the bucket (with
    a failure, for the latter), so daily buckets add up to the visitor-day
    totals while an hourly bucket counts a visitor in every hour they were
    seen. `fetches` and `downloads` are event counts."""
    if bucket == "hour":
        cur = _hourly_points(store, current)
        prev = _hourly_points(store, previous) if with_previous else {}
        last_hour = current.end.hour
        out = []
        for h in range(24):
            if h > last_hour:
                out.append({"key": h, "prev_key": h, "cur": None, "prev": None})
                continue
            out.append({
                "key": h,
                "prev_key": h,
                "cur": cur.get(h, _zero_point()),
                "prev": prev.get(h, _zero_point()) if with_previous else None,
            })
        return out
    cur = _daily_points(store, current)
    prev = _daily_points(store, previous) if with_previous else {}
    out = []
    for i in range(n):
        key = (current.start.date() + timedelta(days=i)).isoformat()
        prev_key = (previous.start.date() + timedelta(days=i)).isoformat()
        out.append({
            "key": key,
            "prev_key": prev_key,
            "cur": cur.get(key, _zero_point()),
            "prev": prev.get(prev_key, _zero_point()) if with_previous else None,
        })
    return out


# ---- panels (current window only) ------------------------------------------

def funnel(days: dict) -> dict:
    """Visitor-day funnel, nested so it can never grow step to step. `days` is
    the current window's `_visitor_days` row, the same one its totals read, so
    the funnel runs no query of its own and `downloaded` always equals
    totals.downloaded_visitors."""
    return {
        "visitors": days["visitors"],
        "fetched": days["fetched"],
        "got_result": days["got_result"],
        "downloaded": days["downloaded"],
    }


def _failure_rank(outcome: str) -> tuple[int, str]:
    """Sort key among one visitor-day's failures: FAILURE_ORDER first, then any
    unlisted outcome by name."""
    if outcome in FAILURE_ORDER:
        return FAILURE_ORDER.index(outcome), outcome
    return len(FAILURE_ORDER), outcome


def outcomes(store: Store, window: Window) -> list[dict]:
    """Visitor-days by outcome, ordered by count desc, then outcome. Every
    visitor-day with a result lands in exactly one row: `ok` if every fetch
    that got an outcome was ok, else whichever of its failures comes first in
    FAILURE_ORDER. So the ok row equals totals.worked_visitors, the other rows
    add up to totals.failed_visitors and the upstream_error row equals
    totals.upstream_visitors."""
    local = _local(window.tz)
    rows = store.query(
        f"SELECT DISTINCT date({local}) AS day, visitor, outcome FROM events "
        "WHERE ts >= ? AND ts < ? AND type='fetch' AND outcome IS NOT NULL",
        [window.start_utc, window.end_utc],
    )
    seen: dict[tuple[str, str], set[str]] = {}
    for r in rows:
        seen.setdefault((r["day"], r["visitor"]), set()).add(r["outcome"])
    counts: dict[str, int] = {}
    for got in seen.values():
        failures = got - {"ok"}
        label = min(failures, key=_failure_rank) if failures else "ok"
        counts[label] = counts.get(label, 0) + 1
    return [{"outcome": o, "count": c}
            for o, c in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]


def platforms(store: Store, window: Window) -> list[dict]:
    """Per platform, ordered by fetches desc, then platform. `fetches` and
    `downloads` are event counts; `worked_visitors` and `failed_visitors` are
    that platform's visitor-days by the totals' rule, so one visitor can work
    on one platform and fail on another the same day. A platform with only
    downloads in the window has 0 and 0."""
    rows = store.query(
        "SELECT platform, "
        "COALESCE(SUM(CASE WHEN type='fetch' THEN 1 ELSE 0 END), 0) AS fetches, "
        "COALESCE(SUM(CASE WHEN type='download' THEN 1 ELSE 0 END), 0) AS downloads "
        "FROM events WHERE ts >= ? AND ts < ? AND platform IS NOT NULL "
        "AND type IN ('fetch', 'download') "
        "GROUP BY platform ORDER BY fetches DESC, platform ASC",
        [window.start_utc, window.end_utc],
    )
    local = _local(window.tz)
    days_by_platform = {r["platform"]: r for r in store.query(
        "SELECT platform, "
        "COALESCE(SUM(CASE WHEN o = 1 AND x = 0 THEN 1 ELSE 0 END), 0) AS worked, "
        "COALESCE(SUM(x), 0) AS failed "
        f"FROM (SELECT platform, date({local}) AS day, visitor, "
        "MAX(CASE WHEN outcome='ok' THEN 1 ELSE 0 END) AS o, "
        f"MAX(CASE WHEN {_FAILURE} THEN 1 ELSE 0 END) AS x "
        "FROM events WHERE ts >= ? AND ts < ? AND type='fetch' AND platform IS NOT NULL "
        "GROUP BY platform, day, visitor) GROUP BY platform",
        [window.start_utc, window.end_utc],
    )}
    out = []
    for r in rows:
        days = days_by_platform.get(r["platform"], {"worked": 0, "failed": 0})
        out.append({"platform": r["platform"], "fetches": r["fetches"],
                    "downloads": r["downloads"], "worked_visitors": days["worked"],
                    "failed_visitors": days["failed"]})
    return out


def qualities(store: Store, window: Window) -> list[dict]:
    # Raw heights are bucketed to standard tiers in Python (not SQL) so several
    # non-standard heights collapse into one row; re-sum and re-sort after the
    # per-outcome GROUP BY.
    rows = store.query(
        "SELECT outcome AS quality, COUNT(*) AS count FROM events "
        "WHERE ts >= ? AND ts < ? AND type='download' AND outcome IS NOT NULL "
        "GROUP BY outcome",
        [window.start_utc, window.end_utc],
    )
    counts: dict[str, int] = {}
    for r in rows:
        label = _bucket_quality(r["quality"])
        counts[label] = counts.get(label, 0) + r["count"]
    return [{"quality": q, "count": c}
            for q, c in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]


def countries(store: Store, window: Window) -> list[dict]:
    """Top 10 countries by visitor-days, then exactly one unknown row for NULL
    country counted the same way, always present even when 0."""
    local = _local(window.tz)
    visitor_days = f"COUNT(DISTINCT date({local}) || '|' || visitor)"
    rows = store.query(
        f"SELECT country, {visitor_days} AS visitors FROM events "
        "WHERE ts >= ? AND ts < ? AND country IS NOT NULL "
        "GROUP BY country ORDER BY visitors DESC, country ASC LIMIT 10",
        [window.start_utc, window.end_utc],
    )
    out = [{"country": r["country"], "visitors": r["visitors"]} for r in rows]
    unknown = store.query(
        f"SELECT {visitor_days} AS visitors FROM events "
        "WHERE ts >= ? AND ts < ? AND country IS NULL",
        [window.start_utc, window.end_utc],
    )[0]["visitors"]
    out.append({"country": "unknown", "visitors": unknown})
    return out


def pages(store: Store, window: Window) -> list[dict]:
    rows = store.query(
        "SELECT platform, COALESCE(locale, 'unknown') AS locale, COUNT(*) AS views "
        "FROM events WHERE ts >= ? AND ts < ? AND type='visit' AND platform IS NOT NULL "
        "GROUP BY platform, COALESCE(locale, 'unknown') "
        "ORDER BY views DESC, platform ASC, locale ASC LIMIT 12",
        [window.start_utc, window.end_utc],
    )
    return [{"platform": r["platform"], "locale": r["locale"], "views": r["views"]}
            for r in rows]


def hours(store: Store, window: Window) -> list[dict]:
    local = _local(window.tz)
    rows = store.query(
        f"SELECT CAST(strftime('%H', {local}) AS INTEGER) AS hour, COUNT(*) AS fetches "
        "FROM events WHERE ts >= ? AND ts < ? AND type='fetch' GROUP BY hour",
        [window.start_utc, window.end_utc],
    )
    by_hour = {int(r["hour"]): r["fetches"] for r in rows}
    return [{"hour": h, "fetches": by_hour.get(h, 0)} for h in range(24)]


def sources(store: Store, window: Window) -> list[dict]:
    rows = store.query(
        "SELECT source, COUNT(*) AS visits FROM events "
        "WHERE ts >= ? AND ts < ? AND type='visit' AND source IS NOT NULL "
        "GROUP BY source ORDER BY visits DESC, source ASC",
        [window.start_utc, window.end_utc],
    )
    return [{"source": r["source"], "visits": r["visits"]} for r in rows]


def peak(store: Store, window: Window) -> dict | None:
    """Highest COUNT(DISTINCT visitor) in any 5-minute tumbling bucket among the
    events inside the window. Buckets are floored on UTC epoch seconds
    (bucket = epoch // 300 * 300) so concurrency itself is tz-independent; the
    bucket start is shifted to the owner's tz only to render day and time.
    Ties go to the earliest bucket. None when the window is empty."""
    rows = store.query(
        "SELECT b, COUNT(DISTINCT visitor) AS n FROM ("
        "SELECT (CAST(strftime('%s', ts) AS INTEGER) / 300) * 300 AS b, visitor "
        "FROM events WHERE ts >= ? AND ts < ?) "
        "GROUP BY b ORDER BY n DESC, b ASC LIMIT 1",
        [window.start_utc, window.end_utc],
    )
    if not rows:
        return None
    start = datetime.fromtimestamp(int(rows[0]["b"]), UTC).replace(tzinfo=None)
    local = start + timedelta(minutes=window.tz)
    return {"count": rows[0]["n"], "day": local.date().isoformat(), "time": local.strftime("%H:%M")}


def live(store: Store, now: datetime) -> dict:
    """Independent of the range: people seen in the last 5 minutes, fetches in
    the last 60, and the distinct visitors who hit an upstream_error in the
    last 60. Lower bound only: the spec defines these as `ts >= now - X`, and
    an upper bound at the second-floored `now` would hide events recorded in
    the current second."""
    now_utc = now.astimezone(UTC).replace(tzinfo=None)
    five = _fmt(now_utc - timedelta(minutes=5))
    hour = _fmt(now_utc - timedelta(minutes=60))
    active = store.query(
        "SELECT COUNT(DISTINCT visitor) AS n FROM events WHERE ts >= ?", [five],
    )[0]["n"]
    row = store.query(
        "SELECT COUNT(*) AS fetches, "
        "COUNT(DISTINCT CASE WHEN outcome='upstream_error' THEN visitor END) AS upstream "
        "FROM events WHERE ts >= ? AND type='fetch'",
        [hour],
    )[0]
    return {
        "active_now": active,
        "fetches_last_hour": row["fetches"],
        "upstream_visitors_last_hour": row["upstream"],
    }


# ---- entry points ----------------------------------------------------------

def compute_report(store: Store, range_key: str, tz: int, now: datetime) -> dict:
    """The full report (spec B4). `range_key` must come from parse_range and
    `tz` from parse_tz; `now` is an aware datetime (the router passes
    datetime.now(UTC))."""
    n = RANGES[range_key]
    current, previous = windows(range_key, tz, now)
    bucket = "hour" if range_key == "today" else "day"
    with_previous = has_previous(store, previous)
    # One visitor-day pass over the current window feeds its totals and the funnel.
    days = _visitor_days(store, current.tz, current.start_utc, current.end_utc)
    return {
        "range": range_key,
        "tz": tz,
        "bucket": bucket,
        "has_previous": with_previous,
        "window": {"start": current.first_date, "end": current.last_date},
        "totals": totals(store, current, n, days),
        "previous": totals(store, previous, n) if with_previous else None,
        "series": series(store, current, previous, n, bucket, with_previous),
        "peak": peak(store, current),
        "funnel": funnel(days),
        "outcomes": outcomes(store, current),
        "platforms": platforms(store, current),
        "qualities": qualities(store, current),
        "countries": countries(store, current),
        "pages": pages(store, current),
        "hours": hours(store, current),
        "sources": sources(store, current),
        "live": live(store, now),
    }


def _minutes_ago(ts: str, now: datetime) -> int:
    """Whole minutes (floor) between a stored UTC text and the aware `now`,
    never negative even under clock skew."""
    then = datetime.strptime(ts, _TS_FORMAT).replace(tzinfo=UTC)
    return max(0, int((now - then).total_seconds() // 60))


def compute_resolvers(store: Store, tz: int, now: datetime) -> dict:
    """Resolver health over the rolling 24 hours [now - 24h, now), fetch events
    only (spec B5). Always the five platforms in a fixed order. `tz` is
    accepted for symmetry with the report; the response carries no clock
    times, so it does not influence the numbers. `now` must be aware: a naive
    one raises ValueError, as it does for the report.

    `fetches` is the raw count of lookups. `worked_visitors` and
    `failed_visitors` follow the report's rule, grouped on the visitor hash
    alone because the card has no days: worked with an ok fetch and no
    failure, failed with at least one failure, neither when no fetch got an
    outcome. `top_failure` is the failure the most visitors hit, ties by name;
    unlike the report's outcomes, a visitor who hit two failures counts toward
    both."""
    now_utc = _local_now(now, 0)  # naive UTC, behind the report's aware-now guard
    start, end = _fmt(now_utc - timedelta(hours=24)), _fmt(now_utc)
    failed = f"{_FAILURE} AND platform IS NOT NULL"
    counts = {r["platform"]: r for r in store.query(
        "SELECT platform, COUNT(*) AS fetches "
        "FROM events WHERE ts >= ? AND ts < ? AND type='fetch' AND platform IS NOT NULL "
        "GROUP BY platform",
        [start, end],
    )}
    visitors = {r["platform"]: r for r in store.query(
        "SELECT platform, "
        "COALESCE(SUM(CASE WHEN o = 1 AND x = 0 THEN 1 ELSE 0 END), 0) AS worked, "
        "COALESCE(SUM(x), 0) AS failed "
        "FROM (SELECT platform, visitor, "
        "MAX(CASE WHEN outcome='ok' THEN 1 ELSE 0 END) AS o, "
        f"MAX(CASE WHEN {_FAILURE} THEN 1 ELSE 0 END) AS x "
        "FROM events WHERE ts >= ? AND ts < ? AND type='fetch' AND platform IS NOT NULL "
        "GROUP BY platform, visitor) GROUP BY platform",
        [start, end],
    )}
    top: dict[str, dict] = {}
    for r in store.query(
        "SELECT platform, outcome, COUNT(DISTINCT visitor) AS visitors FROM events "
        f"WHERE ts >= ? AND ts < ? AND {failed} "
        "GROUP BY platform, outcome ORDER BY visitors DESC, outcome ASC",
        [start, end],
    ):
        top.setdefault(r["platform"], {"outcome": r["outcome"], "visitors": r["visitors"]})
    last = {r["platform"]: r["last"] for r in store.query(
        f"SELECT platform, MAX(ts) AS last FROM events WHERE ts >= ? AND ts < ? AND {failed} "
        "GROUP BY platform",
        [start, end],
    )}
    rows = []
    for platform in PLATFORMS:
        c = counts.get(platform)
        v = visitors.get(platform, {"worked": 0, "failed": 0})
        last_ts = last.get(platform)
        rows.append({
            "platform": platform,
            "fetches": c["fetches"] if c else 0,
            "worked_visitors": v["worked"],
            "failed_visitors": v["failed"],
            "top_failure": top.get(platform),
            "last_failure_min_ago": _minutes_ago(last_ts, now) if last_ts else None,
        })
    return {"platforms": rows}
