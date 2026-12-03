"""Synthetic Pomopal data for local development and tests.

Generates users with distinct, persistent habits (chronotype, cadence, preferred
session length, favourite labels and sounds) so every Wrapped slide has
something interesting to say. Fully vectorized: 2k users x 2 years ≈ 1M rows in
a few seconds.
"""

from __future__ import annotations

import uuid

import numpy as np
import pandas as pd

from .extract import RawData, normalize

FIRST = ["Ava", "Kai", "Mina", "Leo", "Zara", "Noah", "Ira", "Sam", "Yuki", "Ravi",
         "Lena", "Omar", "Nia", "Theo", "Priya", "Jonas", "Maya", "Eli", "Sana", "Finn"]
LAST = ["Park", "Shrestha", "Ito", "Silva", "Novak", "Okafor", "Reyes", "Klein",
        "Haddad", "Chen", "Moreau", "Gupta", "Larsen", "Torres", "Abe"]
LABELS = ["Calculus", "Organic Chemistry", "Thesis", "Leetcode", "Spanish",
          "Physics", "Reading", "Side Project", "Biology", "Essay", "History",
          "Linear Algebra", "Design", "MCAT Prep", "Piano Theory", "Untitled Session"]
SOUNDS = [("library", "Rainy Café"), ("library", "Brown Noise"), ("library", "Forest Stream"),
          ("library", "Library Ambience"), ("youtube", "Lofi Hip Hop Radio"),
          ("youtube", "Studio Ghibli Piano"), ("default", "Tick Tock"), ("none", None)]
ZONES = ["America/Chicago", "America/New_York", "America/Los_Angeles", "Europe/London",
         "Asia/Kathmandu", "Asia/Tokyo", "Europe/Berlin", "Australia/Sydney"]
POMO_LENGTHS = np.array([25, 30, 45, 50, 60, 90])


def generate(year: int, n_users: int = 500, seed: int = 7) -> RawData:
    rng = np.random.default_rng(seed)

    # ---------------------------------------------------------------- users
    user_ids = np.array([str(uuid.UUID(int=int(x))) for x in rng.integers(0, 2**63, n_users)])
    first = rng.choice(FIRST, n_users)
    last = rng.choice(LAST, n_users)
    names = np.char.add(np.char.add(first.astype(str), " "), last.astype(str))
    usernames = np.char.lower(np.char.add(first.astype(str), rng.integers(1, 999, n_users).astype(str)))
    zones = rng.choice(ZONES, n_users, p=[0.3, 0.2, 0.15, 0.08, 0.1, 0.07, 0.05, 0.05])

    # Habit profile per user.
    peak_hour = rng.choice([7.5, 11.0, 15.0, 20.0, 23.5], n_users, p=[0.15, 0.2, 0.25, 0.25, 0.15])
    peak_hour = peak_hour + rng.normal(0, 0.8, n_users)
    hour_spread = rng.uniform(1.0, 3.0, n_users)
    active_prob = rng.beta(1.6, 3.4, n_users)  # chance of studying on a given day
    sessions_per_day = rng.gamma(1.6, 1.1, n_users) + 0.6
    pomo_len = rng.choice(POMO_LENGTHS, n_users, p=[0.45, 0.1, 0.12, 0.18, 0.1, 0.05])
    completion = rng.beta(8, 2, n_users)
    weekend_factor = rng.uniform(0.3, 1.2, n_users)
    # Users join at different points; some are brand new this year.
    join_day = rng.integers(-365, 300, n_users)
    # Bursty users have exam-season spikes.
    burstiness = rng.uniform(0, 1, n_users)

    year_start = pd.Timestamp(f"{year - 1}-01-01")
    n_days = (pd.Timestamp(f"{year + 1}-01-01") - year_start).days

    users = pd.DataFrame({
        "user_id": user_ids,
        "name": names,
        "username": usernames,
        "avatar_url": None,
        "time_zone": zones,
        "created_at": (pd.Timestamp(f"{year}-01-01", tz="UTC")
                       + pd.to_timedelta(join_day, unit="D")),
    })

    # ----------------------------------------------------------- user-days
    day_idx = np.arange(n_days)
    dates = year_start + pd.to_timedelta(day_idx, unit="D")
    dow = dates.day_of_week.to_numpy()
    doy = dates.day_of_year.to_numpy()
    # Exam season bumps around May and December.
    season = 1 + 0.8 * (np.exp(-((doy - 130) / 12) ** 2) + np.exp(-((doy - 340) / 10) ** 2))

    U, D = np.meshgrid(np.arange(n_users), day_idx, indexing="ij")
    U, D = U.ravel(), D.ravel()
    joined = (D - 365) >= join_day[U]
    p = active_prob[U] * np.where(dow[D] >= 5, weekend_factor[U], 1.0)
    p = p * (1 + burstiness[U] * (season[D] - 1))
    active = joined & (rng.random(U.size) < np.clip(p, 0, 0.97))
    U, D = U[active], D[active]

    counts = rng.poisson(sessions_per_day[U]).clip(1, 14)
    su = np.repeat(U, counts)
    sd = np.repeat(D, counts)
    # Position within the day's run of back-to-back pomodoros.
    run_pos = np.arange(su.size) - np.repeat(np.cumsum(counts) - counts, counts)

    # ------------------------------------------------------------- sessions
    length = pomo_len[su].astype(float)
    start_hour = (peak_hour[su] + rng.normal(0, hour_spread[su])) % 24
    local_start = (year_start
                   + pd.to_timedelta(sd, unit="D")
                   + pd.to_timedelta(start_hour * 60 + run_pos * (length + 6), unit="m"))
    done = rng.random(su.size) < completion[su]
    actual = np.where(done, length, np.floor(length * rng.uniform(0.1, 0.95, su.size)))

    # Localize each user's wall-clock start into UTC.
    started = pd.Series(pd.NaT, index=np.arange(su.size), dtype="datetime64[ns, UTC]")
    zone_of = zones[su]
    for tz in np.unique(zone_of):
        m = zone_of == tz
        started[m] = (pd.DatetimeIndex(local_start[m])
                      .tz_localize(tz, ambiguous="NaT", nonexistent="shift_forward")
                      .tz_convert("UTC"))
    keep = started.notna().to_numpy()

    # Labels: each user sticks mostly to 2-3 subjects.
    fav_labels = rng.integers(0, len(LABELS), (n_users, 3))
    label_pick = fav_labels[su, rng.choice(3, su.size, p=[0.6, 0.3, 0.1])]
    label_pick = np.where(rng.random(su.size) < 0.15, len(LABELS) - 1, label_pick)
    fav_sound = rng.integers(0, len(SOUNDS), (n_users, 2))
    sound_pick = fav_sound[su, rng.choice(2, su.size, p=[0.75, 0.25])]

    pomodoros = pd.DataFrame({
        "session_id": [str(uuid.UUID(int=int(x))) for x in rng.integers(0, 2**63, su.size)],
        "user_id": user_ids[su],
        "type": "pomodoro",
        "session_name": np.array(LABELS)[label_pick],
        "planned_minutes": length,
        "actual_minutes": actual,
        "started_at": started,
        "completed": done,
        "sound_kind": np.array([s[0] for s in SOUNDS])[sound_pick],
        "sound_name": np.array([s[1] for s in SOUNDS], dtype=object)[sound_pick],
    })[keep]
    pomodoros["ended_at"] = pomodoros["started_at"] + pd.to_timedelta(pomodoros["actual_minutes"], unit="m")

    # A short break after most completed pomodoros.
    brk = pomodoros[pomodoros["completed"] & (rng.random(len(pomodoros)) < 0.7)]
    breaks = pd.DataFrame({
        "session_id": [str(uuid.uuid4()) for _ in range(len(brk))],
        "user_id": brk["user_id"].to_numpy(),
        "type": "short_break",
        "session_name": None,
        "planned_minutes": 5,
        "actual_minutes": 5,
        "started_at": brk["ended_at"].to_numpy(),
        "ended_at": (brk["ended_at"] + pd.Timedelta(minutes=5)).to_numpy(),
        "completed": True,
        "sound_kind": None,
        "sound_name": None,
    })
    sessions = pd.concat([pomodoros, breaks], ignore_index=True)

    # --------------------------------------------------- streaks / friends
    streaks = pd.DataFrame({
        "user_id": user_ids,
        "longest_streak": rng.integers(0, 60, n_users),
    })
    n_edges = n_users * 3
    a = rng.integers(0, n_users, n_edges)
    # Friends cluster: same time zone is more likely.
    b = np.where(rng.random(n_edges) < 0.6,
                 (a + rng.integers(1, 6, n_edges)) % n_users,
                 rng.integers(0, n_users, n_edges))
    edges = pd.DataFrame({"user_a": user_ids[a], "user_b": user_ids[b]})
    edges = edges[edges.user_a != edges.user_b]
    key = np.sort(edges[["user_a", "user_b"]].to_numpy(), axis=1)
    edges = edges.loc[~pd.DataFrame(key).duplicated().to_numpy()]

    return normalize(RawData(users=users, sessions=sessions, streaks=streaks, friendships=edges))
