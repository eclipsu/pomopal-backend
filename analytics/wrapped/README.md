# Pomopal Wrapped pipeline

A yearly batch job that crunches every user's sessions into a "Wrapped" payload.
It reads from Postgres, runs the numbers in pandas/numpy, and writes one JSON row
per user into `user_wrapped`. The API (`GET /wrapped/:year`) only serves those rows;
it never does the heavy work on a request.

```
Postgres ──extract──▶ RawData ──transform──▶ Prepared ──metrics/build──▶ payloads ──load──▶ user_wrapped
 sessions               typed frames         local-time hour buckets      per-user JSON        (jsonb)
 users/streaks/friends  (or synthetic/CSV)   + cleaned sessions
```

## Run it

```bash
npm run wrapped:setup                                    # once: venv + numpy/pandas/psycopg/pytest
node scripts/apply-sql.js scripts/add-user-wrapped.sql   # once: create the table

npm run wrapped:run -- --year 2026                       # prod: Postgres -> user_wrapped (DB_* from ../../.env)
npm run wrapped:run -- --year 2026 --user you@example.com --sink json --out out/   # one person, read-only
npm run wrapped:run -- --year 2026 --source synthetic --sink json --out out/   # local, no DB
npm run wrapped:run -- --year 2026 --snapshot snapshots/2026 --sink none       # dump the raw extract to CSV
npm run wrapped:run -- --year 2026 --source csv --csv snapshots/2026 --sink json
npm run wrapped:test
```

Reruns are safe: the write is an upsert on `(user_id, year)`.

## What it computes

| Stage | Where | Notes |
|---|---|---|
| Effective minutes | `transform.effective_minutes` | uses `actual_duration_minutes`, then wall clock, then planned if completed. Capped at 240 so a forgotten timer doesn't count as 9 hours. |
| Local time | `transform.to_local` | converts once per time zone. Unknown zones fall back to `America/Chicago`. |
| Hour buckets | `transform.explode_hours` | splits each session across the local hours it covers. A 23:40→00:30 session puts 20 min on one day and 30 on the next, and New Year's Eve is split between the two years. |
| Totals | `metrics.totals` | focus minutes, sessions, completion rate, deep-work blocks (≥50 min), breaks. |
| Patterns | `pivot_minutes`, `heatmap` | 12 months, 7 weekdays, 24 hours, and a 7×24 heatmap. |
| Chronotype | `metrics.chronotype` | minute-weighted circular mean of the focus hour, so 23:00 and 01:00 average to midnight, not noon. |
| Streak in year | `metrics.streak_in_year` | gaps-and-islands over active days. |
| Consistency | `metrics.consistency` | active-week share, weekly coefficient of variation (CV), and the Gini of daily minutes, blended into a 0–100 score. The score is shrunk toward neutral for users with less than about 8 weeks of history. |
| Top labels / sounds | `top_labels`, `top_sounds` | labels are grouped like `session_name_hash` (trimmed, lowercased, spaces collapsed). "Untitled" is excluded. |
| Breaks & rhythm | `metrics.rhythm` | walks pomodoros and breaks in order. Pomodoro→pomodoro within 2 min = skipped break; within 60 min = untimed break. Break→pomodoro: on time (planned + 5 min), overran by N min, or never came back (nothing for 3 h). Pomodoros chained by gaps ≤ 60 min form "sittings"; the longest is ranked by focus minutes. Assigns a break style (Skipper / Stretcher / Vanisher / Freestyler / By the Book). |
| Focus buddy | `metrics.focus_buddies` | exact interval overlap with accepted friends, joined on shared UTC days. Runs in integer space for speed. |
| Rank / growth | `ranks`, `growth` | percentile among users who qualify, and change vs the previous year. |
| Archetype | `metrics.archetypes` | each trait is ranked against the whole cohort, and the user gets the trait where they stand out most. |

A user qualifies with ≥60 focus minutes and ≥3 sessions in the year (`config.py`).

## Payload contract

`build.py` defines the shape. The frontend reads it in `pomopal/src/components/wrapped/`.
If the shape changes, bump `PIPELINE_VERSION` in `config.py` and
`SUPPORTED_WRAPPED_VERSIONS` in `src/wrapped/wrapped.service.ts`. Until a user's row
is regenerated, the API hides any row whose version it doesn't support.

The payload is about 3 KB per user in Postgres. The synthetic run (500 heavy users,
about 500k sessions) takes about 7 s end to end.
