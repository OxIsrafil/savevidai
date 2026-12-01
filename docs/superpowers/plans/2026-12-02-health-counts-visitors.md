# Health Counts Visitors Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every success and failure number on the admin dashboard counts visitors (each visitor once a day) instead of lookups, so one heavy visitor can't make a platform look broken.

**Architecture:** `backend/app/analytics/report.py` derives visitor-day sets on read from the events table (nothing stored changes). The admin frontend follows the new JSON: types, the success formula and copy. Activity numbers stay event counts.

**Tech Stack:** Python 3.12, FastAPI, SQLite, pytest, ruff; TypeScript, React, Vite, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-02-health-counts-visitors-design.md`

## Global Constraints

- Visitor-day = (local day in the owner's tz, visitor hash) in the report: the funnel's unit, `date({_local(tz)})` plus `visitor`. The rolling-24-hour resolver card groups on the hash alone. No new stored field or identifier.
- A failure is a fetch with an outcome set and not `ok`. A fetch with no outcome is neither.
- Worked = a visitor-day with at least one fetch with an outcome, every such fetch `ok`. Failed = at least one failure. Upstream = at least one `upstream_error`. Success = worked / (worked + failed).
- Outcome order for a visitor-day with several failures: `upstream_error`, `not_found`, `private_or_restricted`, `no_video`, `unsupported_post`, `not_configured`, `invalid_url`, then any other outcome by name.
- Activity numbers stay raw event counts: totals `fetches`, `page_views`, `downloads`; `hours`; `fetches_last_hour`; platform `fetches` and `downloads`; resolver `fetches`.
- Injected `now` only, never SQLite `datetime('now')`; tz validated by `parse_tz` and inlined only through `_local` / `_tzmod`.
- No em dashes, no emoji anywhere: code, comments, copy, commits.
- TDD. Backend from `backend/` with `source .venv/bin/activate`: `pytest -q` passes with no new warnings (baseline 7 on Python 3.12, 8 on a local 3.14), `ruff check .` clean. Frontend from `frontend/`: `npx vitest run src/admin` passes, `npm run lint` clean.
- Branch `fix/admin-health-visitors`. Conventional commit prefixes; every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A visitor who hits two different failures in one day (16% of failing visitor-days in production): one failed visitor-day, one outcome row chosen by the order, counted as upstream if either failure was `upstream_error`. Test in Task 1.
2. A visitor active on both sides of the owner's local midnight: two visitor-days, with totals, outcomes and the daily series agreeing. Test in Task 1.
3. A visitor on two platforms the same day, failing on one: worked on one platform, failed on the other, failed overall. Tests in Task 1 (platforms) and Task 2 (resolvers).
4. An outcome code the order does not list (a future error): it is a failure, ranks after `invalid_url`, ties broken by name. Test in Task 1.
5. Today's hourly view: a visitor who failed in two hours counts in both hourly buckets but once in the total, so the hourly line can sum above the headline. Tests in Task 1 (backend) and Task 3 (fixture invariant).

---

### Task 1: Report numbers count visitors

**Files:**
- Modify: `backend/app/analytics/report.py` (`_visitor_days`, `_COUNTS_SQL`, `totals`, `_SERIES_VALUES`, `_zero_point`, `_point`, `outcomes`, `platforms`, `live`, their docstrings)
- Test: `backend/tests/test_report.py`, `backend/tests/test_admin_api.py`

**Interfaces:**
- Produces, in `GET /api/admin/report` (Task 3 reads these):
  - `totals` and `previous` keys: `visitors, page_views, fetches, worked_visitors, failed_visitors, upstream_visitors, downloads, downloaded_visitors, new_visitors, returning_visitors, complete_days, complete_day_visitors`. `ok_fetches`, `failed_fetches`, `upstream_errors` are gone.
  - series values: `{visitors, fetches, downloads, failed_visitors}`.
  - `outcomes`: `[{"outcome": str, "count": int}]`, count in visitor-days, ordered count desc then outcome asc.
  - `platforms`: `[{"platform", "fetches", "downloads", "worked_visitors", "failed_visitors"}]`, ordered fetches desc then platform asc; a platform with only downloads in the window has 0 and 0.
  - `live`: `{active_now, fetches_last_hour, upstream_visitors_last_hour}`.
  - Module constant `FAILURE_ORDER: tuple[str, ...]`, the order above.

- [ ] **Step 1: Move the existing tests to the new shape**

  In both test files `TOTAL_KEYS` swaps `ok_fetches, failed_fetches, upstream_errors` for `worked_visitors, failed_visitors, upstream_visitors`; `zeros()` and every series assertion rename `failed_fetches` to `failed_visitors` with the same values (each seeded failure is its own visitor-day). Then:

  - `test_totals_every_key_for_the_current_window`: `"worked_visitors": 2` ((09-20 v1), (09-21 v1)), `"failed_visitors": 2` ((09-20 v2) no_video, (09-22 v3) upstream then ok), `"upstream_visitors": 1`; every other key unchanged.
  - `test_totals_for_the_previous_window_use_its_own_cuts`: `"worked_visitors": 1, "failed_visitors": 0, "upstream_visitors": 0`.
  - `test_a_fetch_with_no_outcome_is_not_a_failure`: `totals["failed_visitors"] == 1`, `totals["worked_visitors"] == 0`, `series[3]["cur"]["failed_visitors"] == 1`.
  - `test_report_carries_every_key_of_spec_b4`: `set(out["live"]) == {"active_now", "fetches_last_hour", "upstream_visitors_last_hour"}`.
  - `test_outcomes_include_ok_ordered_by_count_then_name`: `[{"outcome": "ok", "count": 2}, {"outcome": "no_video", "count": 1}, {"outcome": "upstream_error", "count": 1}]`.
  - `test_platforms_breakdown_and_ordering`:
    ```python
    {"platform": "reddit", "fetches": 2, "downloads": 2, "worked_visitors": 0, "failed_visitors": 1},
    {"platform": "twitter", "fetches": 2, "downloads": 1, "worked_visitors": 2, "failed_visitors": 0},
    {"platform": "tiktok", "fetches": 1, "downloads": 0, "worked_visitors": 0, "failed_visitors": 1},
    ```
  - `test_live_block_is_range_independent_and_uses_the_last_minutes`, `test_live_block_zero_on_empty_store`, `test_live_upstream_counts_only_resolver_errors`: key `upstream_visitors_last_hour`, values unchanged.
  - `test_a_fetch_with_no_outcome_is_no_outcome_row_and_no_resolver_failure`: report half unchanged; its resolver half stays on the old shape until Task 2.
  - `test_admin_api.py::test_report_counts_a_recent_event_in_totals_and_live`: `body["totals"]["upstream_visitors"] == 1`, `body["live"] == {"active_now": 1, "fetches_last_hour": 1, "upstream_visitors_last_hour": 1}`, `body["platforms"] == [{"platform": "twitter", "fetches": 1, "downloads": 0, "worked_visitors": 0, "failed_visitors": 1}]`.

- [ ] **Step 2: Add the new tests to `test_report.py`** (all `compute_report(s, "7d", 0, NOW)` unless stated)

  - `test_one_visitor_retrying_dead_links_counts_once`: 500 `not_found` twitter fetches from `"bot"` on 2026-09-20 plus one `ok` twitter fetch each from `"g0"`..`"g8"` that day. Totals: `fetches == 509`, `worked_visitors == 9`, `failed_visitors == 1`, `upstream_visitors == 0`. Outcomes `[{"outcome": "ok", "count": 9}, {"outcome": "not_found", "count": 1}]`. The 09-20 series point has `failed_visitors == 1`, `fetches == 509`. Platforms `[{"platform": "twitter", "fetches": 509, "downloads": 0, "worked_visitors": 9, "failed_visitors": 1}]`.
  - `test_many_visitors_failing_still_shows`: six visitors one `not_found` each, four visitors one `ok` each, same day: `worked_visitors == 4`, `failed_visitors == 6`.
  - `test_two_failure_kinds_in_one_day_land_once_by_the_order`: on 2026-09-20, `"a"`: not_found, upstream_error, ok; `"b"`: invalid_url, no_video; `"c"`: private_or_restricted, not_found. `failed_visitors == 3`, `worked_visitors == 0`, `upstream_visitors == 1`; outcomes `[{"outcome": "no_video", "count": 1}, {"outcome": "not_found", "count": 1}, {"outcome": "upstream_error", "count": 1}]`. Also assert the spec invariants on this report and on `_seed_week()`: the `ok` row (0 when absent) equals `worked_visitors`, the non-ok rows sum to `failed_visitors`, the `upstream_error` row (0 when absent) equals `upstream_visitors`.
  - `test_an_unlisted_outcome_ranks_after_invalid_url_by_name`: `"a"`: invalid_url, zz_new; `"b"`: rate_limited, aa_new. Outcomes `[{"outcome": "aa_new", "count": 1}, {"outcome": "invalid_url", "count": 1}]`, `failed_visitors == 2`.
  - `test_local_midnight_splits_one_hash_into_two_visitor_days`: tz 360, `"x"` not_found at `2026-09-20 17:50:00` (local 09-20 23:50) and at `2026-09-20 18:10:00` (local 09-21 00:10). `failed_visitors == 2`, outcomes `[{"outcome": "not_found", "count": 2}]`, daily series 09-20 and 09-21 each `failed_visitors == 1`.
  - `test_two_platforms_one_day_work_on_one_fail_on_the_other`: `"m"` twitter ok and tiktok not_found on 09-20. Platforms twitter `worked_visitors 1, failed_visitors 0`, tiktok `worked_visitors 0, failed_visitors 1`; totals `worked_visitors == 0`, `failed_visitors == 1`.
  - `test_hourly_buckets_count_a_visitor_in_each_hour_they_failed`: `compute_report(s, "today", 0, NOW)`, `"h"` not_found at `2026-09-23 03:10:00` and `05:20:00`. `totals["failed_visitors"] == 1`; series hours 3 and 5 each `failed_visitors == 1`.
  - `test_live_counts_visitors_who_hit_a_resolver_error`: at `at(minutes=-2)`, `"a"` five upstream_error fetches, `"b"` one, `"c"` one not_found. `live == {"active_now": 3, "fetches_last_hour": 7, "upstream_visitors_last_hour": 2}`.

- [ ] **Step 3: Run and watch them fail**

  Run: `pytest -q tests/test_report.py tests/test_admin_api.py`
  Expected: FAIL on the renamed keys and the new tests.

- [ ] **Step 4: Implement in `report.py`**

  - `_visitor_days(store, tz, start_utc, end_utc) -> dict` adds `worked`, `failed`, `upstream` from three more per-visitor-day flags in its existing pass (has an outcome, has a failure, has an upstream_error). `totals()` reads them as `worked_visitors`, `failed_visitors`, `upstream_visitors`; `_COUNTS_SQL` drops its three removed sums.
  - `_SERIES_VALUES` replaces the failed sum with `COUNT(DISTINCT CASE WHEN <failure> THEN visitor END) AS failed_visitors`; `_zero_point` and `_point` follow.
  - `outcomes(store, window) -> list[dict]` selects distinct `(local day, visitor, outcome)` for fetches with an outcome and classifies each visitor-day in Python: `ok` when every outcome is `ok`, else the failure with the smallest `(FAILURE_ORDER.index(o) if o in FAILURE_ORDER else len(FAILURE_ORDER), o)`.
  - `platforms(store, window) -> list[dict]` keeps the volume query without its `ok` sum and merges a second query grouped by `(platform, local day, visitor)` for the two visitor counts.
  - `live(store, now) -> dict` counts `COUNT(DISTINCT CASE WHEN outcome='upstream_error' THEN visitor END)` as `upstream_visitors_last_hour`.
  - Docstrings that describe these numbers say visitor-days, not fetches.

- [ ] **Step 5: Run the whole backend suite and the linter**

  Run: `pytest -q && ruff check .`
  Expected: all pass, warning count at the baseline, ruff clean.

- [ ] **Step 6: Commit**

  ```bash
  git add backend/app/analytics/report.py backend/tests/test_report.py backend/tests/test_admin_api.py
  git commit -m "fix(admin): report success and failure numbers count visitors, not lookups"
  ```

### Task 2: Resolver health counts visitors

**Files:**
- Modify: `backend/app/analytics/report.py` (`compute_resolvers` and its docstring)
- Test: `backend/tests/test_report.py`, `backend/tests/test_admin_api.py`

**Interfaces:**
- Produces, in `GET /api/admin/resolvers` (Task 4 reads it): each row `{"platform", "fetches", "worked_visitors", "failed_visitors", "top_failure": {"outcome", "visitors"} | None, "last_failure_min_ago"}`. `ok` and `top_failure.count` are gone; `fetches` and `last_failure_min_ago` unchanged.

- [ ] **Step 1: Move the existing tests to the new shape**

  - `test_resolvers_five_fixed_rows_over_the_rolling_24_hours`:
    ```python
    by["twitter"] == {"platform": "twitter", "fetches": 3, "worked_visitors": 2, "failed_visitors": 1,
                      "top_failure": {"outcome": "not_found", "visitors": 1}, "last_failure_min_ago": 12}
    by["tiktok"] == {"platform": "tiktok", "fetches": 0, "worked_visitors": 0, "failed_visitors": 0,
                     "top_failure": None, "last_failure_min_ago": None}
    by["reddit"] == {"platform": "reddit", "fetches": 4, "worked_visitors": 0, "failed_visitors": 4,
                     "top_failure": {"outcome": "not_found", "visitors": 2}, "last_failure_min_ago": 61}
    by["instagram"] == {"platform": "instagram", "fetches": 1, "worked_visitors": 1, "failed_visitors": 0,
                        "top_failure": None, "last_failure_min_ago": None}
    ```
    Reddit's not_found and upstream_error tie at two visitors; the name breaks it. The tz assertion stays.
  - `test_a_fetch_with_no_outcome_is_no_outcome_row_and_no_resolver_failure`, resolver half: `{"platform": "twitter", "fetches": 2, "worked_visitors": 1, "failed_visitors": 0, "top_failure": None, "last_failure_min_ago": None}`.
  - `test_admin_api.py::test_resolvers_gate_and_five_fixed_rows`: `rows[0] == {"platform": "twitter", "fetches": 2, "worked_visitors": 1, "failed_visitors": 1, "top_failure": {"outcome": "not_found", "visitors": 1}, "last_failure_min_ago": 2}`; `rows[1]` the tiktok zero row in the new shape.

- [ ] **Step 2: Add the new tests to `test_report.py`**

  - `test_resolvers_count_a_retrying_visitor_once`: twitter, `"bot"` 300 not_found and one upstream_error at `at(minutes=-30)`, `"g1"`..`"g5"` one ok each at `at(minutes=-20)`, `"d"` one not_found at `at(minutes=-5)`. Row: `fetches 307`, `worked_visitors 5`, `failed_visitors 2`, `top_failure {"outcome": "not_found", "visitors": 2}`, `last_failure_min_ago 5`.
  - `test_resolvers_two_platforms_one_visitor`: `"m"` twitter ok and tiktok upstream_error at `at(minutes=-10)`. Twitter `worked_visitors 1, failed_visitors 0, top_failure None`; tiktok `worked_visitors 0, failed_visitors 1, top_failure {"outcome": "upstream_error", "visitors": 1}`.

- [ ] **Step 3: Run and watch them fail**

  Run: `pytest -q tests/test_report.py tests/test_admin_api.py`
  Expected: FAIL on the resolver rows.

- [ ] **Step 4: Implement in `compute_resolvers`**

  Visitor counts from a query grouped by `(platform, visitor)` over the window's fetches with a platform; `top_failure` from `COUNT(DISTINCT visitor)` per `(platform, outcome)` among failures, ordered `visitors DESC, outcome ASC`, first row per platform. The fetch count and last-failure queries stay.

- [ ] **Step 5: Run the whole backend suite and the linter**

  Run: `pytest -q && ruff check .`
  Expected: all pass, warning count at the baseline, ruff clean.

- [ ] **Step 6: Commit**

  ```bash
  git add backend/app/analytics/report.py backend/tests/test_report.py backend/tests/test_admin_api.py
  git commit -m "fix(admin): resolver health counts visitors, not lookups"
  ```

### Task 3: Analytics page reads visitor counts

**Files:**
- Modify: `frontend/src/admin/lib/api.ts` (`Totals`, `SeriesValues`, `PlatformRow`, `Live`), `lib/metrics.ts` (`successRate`), `pages/AnalyticsPage.tsx`, `components/TrendCard.tsx` (`METRICS`), `components/LiveStrip.tsx`
- Test: `test/fixtures.ts`, `test/fixtures.test.ts`, `lib/metrics.test.ts`, `components/TrendCard.test.tsx`, `components/LiveStrip.test.tsx`, `components/Donut.test.tsx`, `pages/AnalyticsPage.test.tsx`

**Interfaces:**
- Consumes: the Task 1 JSON exactly.
- Produces: `successRate(t: Totals): number | null` = `ratio(t.worked_visitors, t.worked_visitors + t.failed_visitors)`. `successTone(total, ok)` keeps its signature.

- [ ] **Step 1: Fixtures in the new shape (`test/fixtures.ts`)**

  - `REPORT_7D.totals`: `worked_visitors: 1240, failed_visitors: 148, upstream_visitors: 17`; `previous`: `1131, 159, 21`. Daily failed values: `DAYS_7` 22, 23, 23, 24, 22, 20, 14; `DAYS_7_PREV` 24, 22, 25, 26, 24, 22, 16.
  - `REPORT_7D.outcomes`: ok 1240, not_found 80, invalid_url 32, upstream_error 17, private_or_restricted 8, no_video 7, unsupported_post 4.
  - `REPORT_7D.platforms` as `{fetches, downloads, worked_visitors, failed_visitors}`: twitter 1684, 1389, 760, 62; tiktok 612, 503, 270, 32; instagram 298, 236, 118, 22; reddit 141, 112, 60, 7; facebook 77, 70, 32, 5.
  - `REPORT_TODAY.totals`: `126, 14, 2`; `previous`: `115, 13, 1`. Outcomes: ok 126, not_found 8, invalid_url 3, upstream_error 2, no_video 1. Platforms: twitter 168, 139, 77, 6; tiktok 61, 50, 28, 2; instagram 30, 24, 12, 3; reddit 14, 12, 6, 1; facebook 7, 7, 3, 0. The hourly failed values stay (they sum to 23 and 21, above the totals, as the visitors line does); say so in the comment beside the visitors note.
  - `REPORT_90D.totals`: `16120, 1924, 221`; `X90 = spread(1924, N90, 4)`; platforms multiply all four numbers by 13.
  - `EMPTY_REPORT`: zeros in the new keys. Every `live`: `upstream_visitors_last_hour` in place of `upstream_last_hour` (`LIVE` keeps 0).
  - `REPORT_7D_NO_PLATFORM` is unchanged in code; its doc comment stops tying the 56 platform-less fetches to the outcome rows.

- [ ] **Step 2: Tests in the new shape**

  - `fixtures.test.ts` `checkShape`: new `TOTAL_KEYS`; drop `outcomes sum == fetches`, `platforms ok sum == ok_fetches`, `ok + failed == fetches`; add: outcome rows sum to `worked + failed`, the `ok` row (0 when absent) equals `worked_visitors`, the other rows sum to `failed_visitors`, the `upstream_error` row (0 when absent) equals `upstream_visitors`, `worked + failed <= funnel.fetched`, `worked <= funnel.got_result`, and each platform has `worked_visitors + failed_visitors <= fetches`. Series sums: 7d and 90d check `failed_visitors` against the totals; today moves `failed_visitors` next to `visitors` as greater than the total. The 7d test asserts `worked / (worked + failed)` close to 0.89 and `outcomes[1]` equal to `{ outcome: "not_found", count: 80 }`. The no-platform test asserts `REPORT_7D.totals.fetches` minus its platform fetches is 56 directly and checks the per-platform visitor bound. The resolvers test stays on the old shape until Task 4.
  - `metrics.test.ts`: `successRate(t)` close to `1240 / 1388`; `ratioDelta(successRate, t, p)` close to `(1240 / 1388 - 1131 / 1290) / (1131 / 1290)`.
  - `Donut.test.tsx`: the hint uses `ratio(p.worked_visitors, p.worked_visitors + p.failed_visitors)`; "92% worked" stays.
  - `TrendCard.test.tsx`: tab 4 reads "Failed visitors" and "148" with "-7%" in green; "Failed visitors per day" replaces "Failed fetches per day"; the no-truncate figures are "1,742", "2,812", "2,310", "148".
  - `LiveStrip.test.tsx`: props use `upstream_visitors_last_hour`; texts "0 hit a resolver error in the last hour", "1 hit a resolver error in the last hour", "2 hit a resolver error in the last hour" (still amber), "1,500 hit a resolver error in the last hour".
  - `AnalyticsPage.test.tsx`: Success rate "89%", "+2%", sub "visitors whose links all worked"; Resolver errors "17", "-19%", sub "visitors who hit one"; Fetch outcomes hint "Each visitor counted once a day", `getAllByText("89%")` and `getAllByText("80")` each length 2, "5.8%" stays; Platforms "92% worked" stays; Failed on our side "17" stays.

- [ ] **Step 3: Run and watch them fail**

  Run: `npx vitest run src/admin`
  Expected: FAIL on the copy and the moved fields.

- [ ] **Step 4: Implement**

  - `api.ts` types follow the Task 1 JSON (`SeriesValues` swaps `failed_fetches` for `failed_visitors`, so `SeriesMetric` follows).
  - `metrics.ts`: `successRate` as in Interfaces.
  - `AnalyticsPage.tsx`: Success rate sub "visitors whose links all worked"; Resolver errors value and delta read `upstream_visitors`, sub "visitors who hit one"; Fetch outcomes hint "Each visitor counted once a day"; each platform slice hint `` `${formatShare(ratio(pl.worked_visitors, pl.worked_visitors + pl.failed_visitors))} worked` ``.
  - `TrendCard.tsx`: the fourth metric is `{ key: "failed_visitors", label: "Failed visitors", color: COLORS.red, invert: true }`.
  - `LiveStrip.tsx`: amber when `upstream_visitors_last_hour > 0`; text `{n} hit a resolver error in the last hour`, with no noun, like "on the site now".

- [ ] **Step 5: Run the admin tests and the type check**

  Run: `npx vitest run src/admin && npm run lint`
  Expected: all pass, tsc clean.

- [ ] **Step 6: Commit**

  ```bash
  git add frontend/src/admin
  git commit -m "fix(admin): analytics page counts visitors for success and failures"
  ```

### Task 4: Resolver health card reads visitor counts, docs

**Files:**
- Modify: `frontend/src/admin/lib/api.ts` (`ResolverRow`), `components/ResolverHealth.tsx`, `CLAUDE.md` (admin dashboard section)
- Test: `components/ResolverHealth.test.tsx`, `test/fixtures.ts` (`RESOLVERS`), `test/fixtures.test.ts`

**Interfaces:**
- Consumes: the Task 2 JSON exactly.

- [ ] **Step 1: `RESOLVERS` in the new shape**

  `{fetches, worked_visitors, failed_visitors, top_failure, last_failure_min_ago}`: twitter 574, 61, 4, `{ outcome: "not_found", visitors: 3 }`, 12; tiktok 208, 25, 3, `{ outcome: "not_found", visitors: 2 }`, 27; reddit 46, 9, 1, `{ outcome: "no_video", visitors: 1 }`, 190; instagram 101, 6, 3, `{ outcome: "private_or_restricted", visitors: 2 }`, 0; facebook 0, 0, 0, null, null. `fixtures.test.ts` checks the facebook row in this shape and `worked_visitors + failed_visitors <= fetches` on every row.

- [ ] **Step 2: Tests in the new shape (`ResolverHealth.test.tsx`)**

  - Hint: "Each visitor counted once a day. Resolver errors mean the service we use failed, not the visitor's link".
  - Rows: twitter "65 visitors, 574 lookups, Deleted or missing for 3, last failed 12 min ago" and "94%" green (`#30d158`); tiktok "89%" yellow (`#ffd60a`); reddit "10 visitors, 46 lookups, No video in the post for 1, last failed 3 h ago"; instagram "9 visitors, 101 lookups, Private or restricted for 2, last failed just now" and "67%" red (`#ff453a`); facebook "0 visitors, 0 lookups", "No lookups", no percent.
  - New `test("one visitor and one lookup read in the singular")`: a single twitter row `{fetches: 1, worked_visitors: 1, failed_visitors: 0, top_failure: null, last_failure_min_ago: null}` plus the four other platforms at zero shows "1 visitor, 1 lookup" and "100%".

- [ ] **Step 3: Run and watch them fail**

  Run: `npx vitest run src/admin/components/ResolverHealth.test.tsx src/admin/test/fixtures.test.ts`
  Expected: FAIL on the row text and the shape.

- [ ] **Step 4: Implement**

  - `ResolverRow`: `{ platform; fetches; worked_visitors; failed_visitors; top_failure: { outcome: string; visitors: number } | null; last_failure_min_ago }`.
  - `ResolverHealth.tsx`: visitors = worked + failed; row text `{v} visitor|visitors, {f} lookup|lookups`, then `, {outcomeLabel} for {n}` when there is a top failure, then `, last failed {ago}`; percent `worked / (worked + failed)`; tone `successTone(worked + failed, worked)`, "No lookups" when it is `none`; the hint from Step 2.
  - `CLAUDE.md`, admin dashboard section, one bullet: success and failure numbers on both pages count visitor-days (each visitor once a day, however many links), so one heavy visitor can't drag a platform down; activity numbers (page views, fetches, downloads, the hours chart, fetches in the last hour) count events; spec `docs/superpowers/specs/2026-12-02-health-counts-visitors-design.md`.

- [ ] **Step 5: Run every admin test, the type check and the build**

  Run: `npx vitest run src/admin && npm run build`
  Expected: all pass, tsc clean, the Vite build succeeds.

- [ ] **Step 6: Commit**

  ```bash
  git add frontend/src/admin CLAUDE.md
  git commit -m "fix(admin): resolver health card counts visitors; document the rule"
  ```
