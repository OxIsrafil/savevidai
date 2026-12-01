# Health numbers count visitors, not lookups

Date: 2026-12-02. Status: approved by the owner as "each visitor's repeated failures count
once" ("yes fix the dashboard health numbers"). Counting successes per visitor too is my call,
made on the production data below.

## Why

The admin dashboard judges health by lookups. One visitor retrying dead links, most likely a
script, drags a platform down: one visitor-day made 1,095 of X's 1,099 "not found" in the week
of Nov 23, and X read 52% that week while it worked for everyone else. Five weeks since late
September looked broken that way. The owner wants the health numbers to say whether a platform
works for people, so one heavy visitor can't make it look broken, while a real problem still
shows, like September's false "not found" that hit about a third of X's visitors every day for
about ten days.

## Goals, non-goals, anti-goals

- Goal: every success and failure number on both admin pages counts visitors, each visitor once
  a day. Activity numbers (page views, fetches, downloads, the hours chart, fetches in the last
  hour) stay event counts.
- Non-goals: blocking or rate-limiting heavy visitors, changing stored events or retention,
  new tone thresholds, Instagram's own failure rate.
- Anti-goals: a rule that hides a real, widespread problem. Any new stored field or identifier:
  the daily-rotating visitor hash stays the only thing grouped on.

## Approaches (production data, Sep 1 to Dec 2)

1. Count a visitor's repeated failures once, every success as it is (the one-line proposal).
   Script days read 97-99%, but September's nine worst false-404 days read 85-96%, all but one
   green. It hides exactly the problem the owner raised in September. Rejected.
2. Average each visitor's own share of lookups that worked. No false alarms on X since Oct 1,
   but those nine days read 81-90%: none red, two green. Rejected, weak signal.
3. Count people: the share of visitors whose lookups all worked, each visitor once a day.
   Those nine days read 61-71% (six red, three yellow). X since Oct 1 has 3 yellow days
   in 62 and no red; today's lookup rate gives 5 yellow and 5 red, all script days. **Picked.**
4. Leave out visitors with more than N lookups a day. Arbitrary cutoff, and it hides a heavy
   real visitor's trouble. Rejected.

Accepted cost of 3: a visitor with ten good links and one deleted post counts as "had a
failure", so normal levels sit lower than the old lookup rate (X about 93%, all platforms about
90%, against 96-97%). The tone thresholds (green from 90%, yellow from 70%) stay; X stays green
on normal days.

## The rule

- Visitor-day: (local day in the owner's tz, visitor hash), the funnel's unit. The resolver card
  has no tz (rolling 24 hours), so there it is the hash alone, which rotates at UTC midnight.
- A failure is a fetch whose outcome is set and is not `ok`. A fetch with no outcome is neither
  (resolve.py always records one; production has none).
- Worked: a visitor-day with at least one fetch with an outcome, and every such fetch `ok`.
  Failed: a visitor-day with at least one failure. Upstream: one with at least one
  `upstream_error`.
- Success = worked / (worked + failed).

## What changes

Backend, `backend/app/analytics/report.py`:

- `totals`: `ok_fetches`, `failed_fetches`, `upstream_errors` are replaced by
  `worked_visitors`, `failed_visitors`, `upstream_visitors`, from the same visitor-day pass as
  the funnel. `fetches` stays the raw count.
- `series`: `failed_fetches` becomes `failed_visitors`, the distinct visitors with a failure in
  each bucket. Daily buckets add up to the total; an hourly bucket counts a visitor in every hour
  they failed, as the visitors line already does.
- `outcomes`: every visitor-day with a result lands in exactly one row: `ok` if it worked, else
  the first failure it hit in this order: `upstream_error`, `not_found`,
  `private_or_restricted`, `no_video`, `unsupported_post`, `not_configured`, `invalid_url`, then
  any other outcome by name (our side first, then the post, then the link). So the `ok` row
  equals `worked_visitors`, the failure rows add up to `failed_visitors`, and the
  `upstream_error` row equals `upstream_visitors`. Order unchanged: count desc, outcome asc.
- `platforms`: `ok` is replaced by `worked_visitors` and `failed_visitors`, visitor-days on that
  platform. `fetches` and `downloads` stay raw, order unchanged.
- `live`: `upstream_last_hour` becomes `upstream_visitors_last_hour`, the distinct visitors with
  an `upstream_error` in the last 60 minutes.
- `compute_resolvers`: per platform, `ok` is replaced by `worked_visitors` and
  `failed_visitors` (by hash, rolling 24 hours), and `top_failure` becomes
  `{outcome, visitors}`: the failure the most visitors hit, ties by name. `fetches` and
  `last_failure_min_ago` stay as they are; tz still changes nothing.

Frontend, `frontend/src/admin`:

- Types follow the API.
- Success rate = worked / (worked + failed). Tile sub: "visitors whose links all worked".
- Resolver errors tile reads `upstream_visitors`, sub "visitors who hit one".
- Fetch outcomes panel hint: "Each visitor counted once a day", as the funnel's. Its numbers and
  bar count visitor-days and add up exactly.
- Platforms panel: each slice's "worked" share is the share of that platform's visitors whose
  links all worked.
- Trend tab "Failed fetches" becomes "Failed visitors".
- Live pill: "{n} hit a resolver error in the last hour", the no-noun pattern of
  "{n} on the site now"; it still turns amber above 0.
- Resolver health rows: "{v} visitor(s), {f} lookup(s), {failure} for {n}, last failed {ago}",
  the percent is worked / (worked + failed), "No lookups" when nobody got a result. The panel
  hint gains "Each visitor counted once a day."

Docs: one CLAUDE.md bullet in the admin section with the rule and a pointer here.

## Constraints

- Aggregate-only analytics, no new event field, nothing stored changes. Every number is computed
  on read from the 90-day events table, so history and the previous-period deltas follow the new
  rule with no migration.
- Injected `now`, never the SQLite clock; tz validated and inlined only as today.
- TDD. No em dashes, no emoji. Backend test warning baseline unchanged.

## Left to the builder

The SQL shape (one pass, or a query plus Python), as long as these hold and are tested:
outcomes `ok` == `worked_visitors`; the failure rows sum to `failed_visitors`; the
`upstream_error` row == `upstream_visitors`; the daily `failed_visitors` series sums to the
total.
