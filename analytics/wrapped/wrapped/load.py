"""Load: write payloads to Postgres (served by the API) or to JSON files."""

from __future__ import annotations

import json
import logging
from pathlib import Path

from .config import PIPELINE_VERSION, DbConfig

log = logging.getLogger(__name__)

UPSERT_SQL = """
INSERT INTO user_wrapped (user_id, year, pipeline_version, payload, generated_at)
VALUES (%s, %s, %s, %s, now())
ON CONFLICT (user_id, year) DO UPDATE
SET pipeline_version = EXCLUDED.pipeline_version,
    payload          = EXCLUDED.payload,
    generated_at     = EXCLUDED.generated_at
"""

BATCH = 500


def to_json_dir(payloads: dict[str, dict], community: dict, year: int, out: Path) -> None:
    target = out / str(year)
    target.mkdir(parents=True, exist_ok=True)
    for uid, payload in payloads.items():
        (target / f"{uid}.json").write_text(json.dumps(payload, ensure_ascii=False))
    (target / "_community.json").write_text(json.dumps(community, indent=2))
    (target / "_index.json").write_text(json.dumps(sorted(payloads), indent=0))
    log.info("wrote %d payloads to %s", len(payloads), target)


def to_postgres(payloads: dict[str, dict], year: int, db: DbConfig | None = None) -> None:
    import psycopg
    from psycopg.types.json import Jsonb

    db = db or DbConfig()
    rows = [(uid, year, PIPELINE_VERSION, Jsonb(p)) for uid, p in payloads.items()]
    with psycopg.connect(**db.connect_kwargs()) as conn:
        with conn.cursor() as cur:
            for i in range(0, len(rows), BATCH):
                cur.executemany(UPSERT_SQL, rows[i:i + BATCH])
        conn.commit()
    log.info("upserted %d rows into user_wrapped for %d", len(rows), year)
