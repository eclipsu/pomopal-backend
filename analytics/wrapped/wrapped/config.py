"""Pipeline-wide knobs. Everything tunable lives here, not in the metrics."""

from __future__ import annotations

import os
from dataclasses import dataclass, field

# Bump when the payload shape changes; the API and UI read it to stay compatible.
PIPELINE_VERSION = 1

# A user needs at least this much focus in the year to get a Wrapped.
MIN_FOCUS_MINUTES = 60
MIN_SESSIONS = 3

# A focus block this long or longer counts as "deep work".
DEEP_WORK_MINUTES = 50

# Sessions longer than this are treated as a forgotten timer and clipped.
MAX_SESSION_MINUTES = 240

# Break / rhythm thresholds (minutes).
SKIP_BREAK_GAP = 2         # next pomodoro within this of the last one ending = break skipped
SITTING_GAP = 60           # a gap longer than this ends a sitting
VANISH_AFTER = 180         # no pomodoro this long after a break started = never came back
ON_TIME_GRACE = 5          # back within planned break + this = on time

# How many labels / sounds to keep in the payload.
TOP_LABELS = 5
TOP_SOUNDS = 3

DEFAULT_TIME_ZONE = "America/Chicago"

UNTITLED_SESSION = "untitled session"

# (start_hour_inclusive, end_hour_exclusive, key, label, blurb) — circular, local time.
CHRONOTYPES = [
    (5, 10, "early_bird", "Early Bird", "You got your best work done before most people finished breakfast."),
    (10, 14, "midday_maker", "Midday Maker", "Late morning to lunch was your power window."),
    (14, 18, "afternoon_grinder", "Afternoon Grinder", "While others slumped after lunch, you locked in."),
    (18, 22, "evening_focuser", "Evening Focuser", "Your focus switched on when the sun went down."),
    (22, 29, "night_owl", "Night Owl", "The world slept. You studied."),  # 22:00 -> 05:00
]

# What a minute of focus "buys" — shown as fun equivalents.
EQUIVALENTS = [
    ("movies", "feature films", 120),
    ("books", "novels read cover to cover", 6 * 60),
    ("flights", "flights from New York to Tokyo", 14 * 60),
    ("podcasts", "podcast episodes", 45),
]


@dataclass(frozen=True)
class DbConfig:
    host: str = field(default_factory=lambda: os.getenv("DB_HOST", "localhost"))
    port: int = field(default_factory=lambda: int(os.getenv("DB_PORT", "5432")))
    user: str = field(default_factory=lambda: os.getenv("DB_USER", "postgres"))
    password: str = field(default_factory=lambda: os.getenv("DB_PASSWORD", ""))
    dbname: str = field(default_factory=lambda: os.getenv("DB_NAME", "postgres"))
    ssl: bool = field(
        default_factory=lambda: os.getenv("DB_SSL") == "true"
        or "neon.tech" in os.getenv("DB_HOST", "")
    )

    def connect_kwargs(self) -> dict:
        """Keyword args for psycopg.connect (handles quoting of odd passwords)."""
        return {
            "host": self.host,
            "port": self.port,
            "user": self.user,
            "password": self.password,
            "dbname": self.dbname,
            "sslmode": "require" if self.ssl else "prefer",
            "application_name": "pomopal-wrapped",
        }
