"""Extract: pull raw rows out of Postgres into typed DataFrames.

Every source (Postgres, synthetic, CSV snapshot) must hand back the same
`RawData` shape so the transform/metrics stages never care where rows came from.

Sessions are pulled for the target year *and* the year before it (for the
year-over-year slide), padded by a day on each side because the year boundary is
applied later in each user's local time zone, not in UTC.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

from .config import DbConfig

log = logging.getLogger(__name__)

SESSION_COLUMNS = [
    "session_id",
    "user_id",
    "type",
    "session_name",
    "planned_minutes",
    "actual_minutes",
    "started_at",
    "ended_at",
    "completed",
    "sound_kind",
    "sound_name",
]
USER_COLUMNS = ["user_id", "name", "username", "avatar_url", "time_zone", "created_at"]
STREAK_COLUMNS = ["user_id", "longest_streak"]
FRIEND_COLUMNS = ["user_a", "user_b"]

FETCH_CHUNK = 50_000


@dataclass
class RawData:
    users: pd.DataFrame
    sessions: pd.DataFrame
    streaks: pd.DataFrame
    friendships: pd.DataFrame

    def save(self, directory: Path) -> None:
        """Snapshot to parquet-free CSVs so a run can be replayed offline."""
        directory.mkdir(parents=True, exist_ok=True)
        for name in ("users", "sessions", "streaks", "friendships"):
            getattr(self, name).to_csv(directory / f"{name}.csv", index=False)


def extraction_window(year: int) -> tuple[datetime, datetime]:
    start = datetime(year - 1, 1, 1, tzinfo=timezone.utc) - timedelta(days=1)
    end = datetime(year + 1, 1, 1, tzinfo=timezone.utc) + timedelta(days=1)
    return start, end


# --------------------------------------------------------------------------- SQL

SESSIONS_SQL = """
SELECT
  s.id::text                                    AS session_id,
  s."userId"::text                              AS user_id,
  s.type::text                                  AS type,
  s.session_name                                AS session_name,
  s.planned_duration_minutes                    AS planned_minutes,
  s.actual_duration_minutes                     AS actual_minutes,
  s.started_at                                  AS started_at,
  s.ended_at                                    AS ended_at,
  s.completed                                   AS completed,
  CASE
    WHEN (s.session_context->'background_sound'->>'enabled') = 'false' THEN 'none'
    ELSE s.session_context->'background_sound'->>'kind'
  END                                           AS sound_kind,
  COALESCE(
    s.session_context->'background_sound'->>'name',
    s.session_context->'background_sound'->>'title'
  )                                             AS sound_name
FROM sessions s
WHERE s.started_at >= %(start)s
  AND s.started_at <  %(end)s
  AND s."userId" IS NOT NULL
"""

USERS_SQL = """
SELECT u.id::text AS user_id, u.name, u.username, u.avatar_url, u.time_zone, u.created_at
FROM users u
WHERE EXISTS (
  SELECT 1 FROM sessions s
  WHERE s."userId" = u.id AND s.started_at >= %(start)s AND s.started_at < %(end)s
)
"""

STREAKS_SQL = """
SELECT st."userId"::text AS user_id, st.longest_streak
FROM streaks st
WHERE st."userId" IS NOT NULL
"""

FRIENDS_SQL = """
SELECT f.requester_id::text AS user_a, f.addressee_id::text AS user_b
FROM friendships f
WHERE f.status = 'accepted' AND f.addressee_id IS NOT NULL
"""


def _read(conn, sql: str, params: dict, columns: list[str]) -> pd.DataFrame:
    """Stream a query through a server-side cursor in chunks."""
    frames: list[pd.DataFrame] = []
    with conn.cursor(name=f"wrapped_{columns[0]}") as cur:
        cur.itersize = FETCH_CHUNK
        cur.execute(sql, params)
        while True:
            rows = cur.fetchmany(FETCH_CHUNK)
            if not rows:
                break
            frames.append(pd.DataFrame.from_records(rows, columns=columns))
    if not frames:
        return pd.DataFrame(columns=columns)
    return pd.concat(frames, ignore_index=True)


def from_postgres(year: int, db: DbConfig | None = None) -> RawData:
    import psycopg  # imported lazily so synthetic runs don't need a driver

    db = db or DbConfig()
    start, end = extraction_window(year)
    params = {"start": start, "end": end}
    log.info("extracting %s .. %s from %s/%s", start.date(), end.date(), db.host, db.dbname)

    with psycopg.connect(**db.connect_kwargs()) as conn:
        conn.read_only = True
        sessions = _read(conn, SESSIONS_SQL, params, SESSION_COLUMNS)
        users = _read(conn, USERS_SQL, params, USER_COLUMNS)
        streaks = _read(conn, STREAKS_SQL, {}, STREAK_COLUMNS)
        friendships = _read(conn, FRIENDS_SQL, {}, FRIEND_COLUMNS)

    log.info(
        "extracted %d sessions, %d users, %d friendships",
        len(sessions), len(users), len(friendships),
    )
    return normalize(RawData(users, sessions, streaks, friendships))


def lookup_user_id(email_or_id: str, db: DbConfig | None = None) -> str:
    """Resolve an email (or pass through a UUID) to users.id."""
    if "@" not in email_or_id:
        return email_or_id
    import psycopg

    db = db or DbConfig()
    with psycopg.connect(**db.connect_kwargs()) as conn:
        conn.read_only = True
        row = conn.execute(
            "SELECT id::text FROM users WHERE lower(email) = lower(%s)", (email_or_id,)
        ).fetchone()
    if not row:
        raise SystemExit(f"no user with email {email_or_id}")
    return row[0]


def from_csv(directory: Path) -> RawData:
    raw = RawData(
        users=pd.read_csv(directory / "users.csv"),
        sessions=pd.read_csv(directory / "sessions.csv"),
        streaks=pd.read_csv(directory / "streaks.csv"),
        friendships=pd.read_csv(directory / "friendships.csv"),
    )
    return normalize(raw)


def normalize(raw: RawData) -> RawData:
    """Coerce dtypes so every source looks identical downstream."""
    s = raw.sessions.copy()
    for col in ("user_id", "session_id"):
        s[col] = s[col].astype(str)
    s["type"] = s["type"].astype("category")
    s["started_at"] = pd.to_datetime(s["started_at"], utc=True, format="mixed")
    s["ended_at"] = pd.to_datetime(s["ended_at"], utc=True, format="mixed")
    s["planned_minutes"] = pd.to_numeric(s["planned_minutes"], errors="coerce").fillna(0)
    s["actual_minutes"] = pd.to_numeric(s["actual_minutes"], errors="coerce")
    s["completed"] = s["completed"].astype("boolean").fillna(False).astype(bool)
    s["session_name"] = s["session_name"].astype("string")
    s["sound_kind"] = s["sound_kind"].astype("string")
    s["sound_name"] = s["sound_name"].astype("string")

    u = raw.users.copy()
    u["user_id"] = u["user_id"].astype(str)
    u["created_at"] = pd.to_datetime(u["created_at"], utc=True, format="mixed")
    for col in ("name", "username", "avatar_url", "time_zone"):
        u[col] = u[col].astype("string")

    st = raw.streaks.copy()
    st["user_id"] = st["user_id"].astype(str)
    st["longest_streak"] = pd.to_numeric(st["longest_streak"], errors="coerce").fillna(0).astype(int)

    f = raw.friendships.copy()
    f["user_a"] = f["user_a"].astype(str)
    f["user_b"] = f["user_b"].astype(str)

    return RawData(users=u, sessions=s, streaks=st, friendships=f)
