"""Transform: clean sessions and project them onto each user's local clock.

The core trick is `explode_hours`: every session is split into the local
hour-buckets it actually covers, so a 23:40 -> 00:30 pomodoro contributes 20
minutes to one day and 30 to the next, and a session that straddles New Year's
Eve is counted in both years correctly. All the time-of-day / day-of-week /
calendar metrics read from these buckets.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from zoneinfo import available_timezones

import numpy as np
import pandas as pd

from .config import DEFAULT_TIME_ZONE, MAX_SESSION_MINUTES, UNTITLED_SESSION
from .extract import RawData

log = logging.getLogger(__name__)

_VALID_TZ = available_timezones()


@dataclass
class Prepared:
    year: int
    users: pd.DataFrame
    sessions: pd.DataFrame  # one row per session, current + previous year
    buckets: pd.DataFrame   # one row per (session, local hour) segment
    streaks: pd.DataFrame
    friendships: pd.DataFrame


def resolve_time_zones(users: pd.DataFrame) -> pd.Series:
    tz = users["time_zone"].fillna(DEFAULT_TIME_ZONE).astype(str)
    bad = ~tz.isin(_VALID_TZ)
    if bad.any():
        log.warning("%d users had an unknown time zone; using %s", int(bad.sum()), DEFAULT_TIME_ZONE)
    return tz.where(~bad, DEFAULT_TIME_ZONE)


def effective_minutes(s: pd.DataFrame) -> pd.Series:
    """Best guess at minutes actually spent, in priority order:
    recorded actual -> wall clock between start and end -> planned if completed."""
    wall = (s["ended_at"] - s["started_at"]).dt.total_seconds() / 60
    minutes = s["actual_minutes"]
    minutes = minutes.fillna(wall.where(wall > 0))
    minutes = minutes.fillna(s["planned_minutes"].where(s["completed"]))
    return minutes.fillna(0).clip(lower=0, upper=MAX_SESSION_MINUTES)


def to_local(utc: pd.Series, tz: pd.Series) -> pd.Series:
    """Convert UTC timestamps to naive local wall-clock, one tz group at a time."""
    out = pd.Series(pd.NaT, index=utc.index, dtype="datetime64[ns]")
    for zone, idx in utc.groupby(tz, observed=True).groups.items():
        out.loc[idx] = utc.loc[idx].dt.tz_convert(zone).dt.tz_localize(None).to_numpy()
    return out


def normalize_label(name: pd.Series) -> pd.Series:
    """Same grouping the backend uses for session_name_hash: trimmed, lowercased,
    inner whitespace collapsed."""
    return (
        name.fillna("")
        .str.strip()
        .str.replace(r"\s+", " ", regex=True)
        .str.lower()
    )


def explode_hours(s: pd.DataFrame) -> pd.DataFrame:
    """Split each session into (local hour bucket, minutes-in-bucket) rows."""
    floor = s["local_start"].dt.floor("h")
    offset = ((s["local_start"] - floor).dt.total_seconds() / 60).to_numpy()
    minutes = s["minutes"].to_numpy()
    n = (np.floor((offset + minutes - 1e-9) / 60).astype(int) + 1).clip(min=1)

    rows = np.repeat(np.arange(len(s)), n)
    # k = index of the bucket within its session (0, 1, 2, ...)
    k = np.arange(rows.size) - np.repeat(np.cumsum(n) - n, n)
    seg_start = np.maximum(offset[rows], k * 60)
    seg_end = np.minimum(offset[rows] + minutes[rows], (k + 1) * 60)

    bucket = floor.to_numpy()[rows] + k.astype("timedelta64[h]")
    out = pd.DataFrame({
        "session_id": s["session_id"].to_numpy()[rows],
        "user_id": s["user_id"].to_numpy()[rows],
        "is_focus": s["is_focus"].to_numpy()[rows],
        "bucket": bucket,
        "minutes": seg_end - seg_start,
    })
    out = out[out["minutes"] > 0]
    ts = out["bucket"].dt
    out["date"] = ts.normalize()
    out["year"] = ts.year.astype("int16")
    out["month"] = ts.month.astype("int8")
    out["dow"] = ts.day_of_week.astype("int8")  # Monday = 0
    out["hour"] = ts.hour.astype("int8")
    return out.reset_index(drop=True)


def prepare(raw: RawData, year: int) -> Prepared:
    users = raw.users.drop_duplicates("user_id").copy()
    users["time_zone"] = resolve_time_zones(users)

    s = raw.sessions.dropna(subset=["started_at"]).drop_duplicates("session_id").copy()
    s = s.merge(users[["user_id", "time_zone"]], on="user_id", how="inner")
    s["minutes"] = effective_minutes(s)
    s = s[s["minutes"] > 0].copy()
    s["is_focus"] = s["type"].astype(str).eq("pomodoro")

    s["local_start"] = to_local(s["started_at"], s["time_zone"])
    s["local_year"] = s["local_start"].dt.year.astype("int16")
    s = s[s["local_year"].between(year - 1, year)].copy()

    s["label_key"] = normalize_label(s["session_name"])
    s.loc[s["label_key"].isin(["", UNTITLED_SESSION]), "label_key"] = pd.NA
    s["sound_kind"] = s["sound_kind"].fillna("none")

    buckets = explode_hours(s)
    buckets = buckets[buckets["year"].between(year - 1, year)].reset_index(drop=True)

    log.info("prepared %d sessions -> %d hour buckets", len(s), len(buckets))
    return Prepared(
        year=year,
        users=users.reset_index(drop=True),
        sessions=s.reset_index(drop=True),
        buckets=buckets,
        streaks=raw.streaks,
        friendships=raw.friendships,
    )
