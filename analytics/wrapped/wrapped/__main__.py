"""Pomopal Wrapped pipeline.

    python -m wrapped --year 2026                          # Postgres -> Postgres
    python -m wrapped --year 2026 --source synthetic --sink json --out out/
    python -m wrapped --year 2026 --snapshot snap/ --sink json   # also keep raw CSVs
    python -m wrapped --year 2026 --source csv --csv snap/ --sink json

DB credentials come from the same DB_* variables as the NestJS app (.env).
"""

from __future__ import annotations

import argparse
import logging
import os
import time
from datetime import date
from pathlib import Path

from . import extract, load, synthetic
from .build import build_payloads
from .transform import prepare

log = logging.getLogger("wrapped")


def load_dotenv(path: Path) -> None:
    """Minimal .env reader so we don't need python-dotenv. Real env wins."""
    if not path.is_file():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="wrapped", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--year", type=int, default=date.today().year)
    ap.add_argument("--source", choices=["postgres", "synthetic", "csv"], default="postgres")
    ap.add_argument("--sink", choices=["postgres", "json", "none"], default="postgres")
    ap.add_argument("--out", type=Path, default=Path("out"), help="JSON sink directory")
    ap.add_argument("--csv", type=Path, help="CSV snapshot directory for --source csv")
    ap.add_argument("--snapshot", type=Path, help="also dump the raw extract as CSVs here")
    ap.add_argument("--user", help="only write this user's payload (email or id); "
                    "the whole cohort is still computed so ranks stay correct")
    ap.add_argument("--users", type=int, default=500, help="synthetic: number of users")
    ap.add_argument("--seed", type=int, default=7, help="synthetic: RNG seed")
    here = Path(__file__).resolve()
    default_env = here.parents[3] / ".env" if len(here.parents) > 3 else Path(".env")
    ap.add_argument("--env", type=Path, default=default_env,
                    help="dotenv file with DB_* vars (default: backend .env)")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)-5s %(name)s: %(message)s")
    if "postgres" in (args.source, args.sink):
        load_dotenv(args.env)

    t0 = time.perf_counter()
    if args.source == "synthetic":
        raw = synthetic.generate(args.year, n_users=args.users, seed=args.seed)
    elif args.source == "csv":
        if not args.csv:
            ap.error("--source csv needs --csv DIR")
        raw = extract.from_csv(args.csv)
    else:
        raw = extract.from_postgres(args.year)
    log.info("extract: %.2fs", time.perf_counter() - t0)

    if args.snapshot:
        raw.save(args.snapshot)

    t1 = time.perf_counter()
    prepared = prepare(raw, args.year)
    log.info("transform: %.2fs", time.perf_counter() - t1)

    t2 = time.perf_counter()
    payloads, community = build_payloads(prepared)
    log.info("metrics: %.2fs for %d users", time.perf_counter() - t2, len(payloads))

    if args.user:
        uid = extract.lookup_user_id(args.user) if args.source == "postgres" else args.user
        if uid not in payloads:
            log.error("user %s has no %d Wrapped (not enough focus, or no sessions)", uid, args.year)
            return 1
        payloads = {uid: payloads[uid]}

    if args.sink == "json":
        load.to_json_dir(payloads, community, args.year, args.out)
    elif args.sink == "postgres":
        load.to_postgres(payloads, args.year)

    log.info("done in %.2fs — %s", time.perf_counter() - t0, community)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
