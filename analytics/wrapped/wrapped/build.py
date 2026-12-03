"""Build: run every metric once for the whole cohort, then stitch per-user JSON.

The payload shape here is the contract with the NestJS API and the /wrapped
page. Bump config.PIPELINE_VERSION when it changes.
"""

from __future__ import annotations

import logging
import math
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from . import metrics as M
from .config import CHRONOTYPES, EQUIVALENTS, PIPELINE_VERSION
from .transform import Prepared

log = logging.getLogger(__name__)

MONTHS = ["January", "February", "March", "April", "May", "June", "July",
          "August", "September", "October", "November", "December"]
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
CHRONO = {k: (label, blurb) for _, _, k, label, blurb in CHRONOTYPES}


def _num(x, digits: int = 0):
    """JSON-safe number: NaN/None -> None, numpy -> python."""
    if x is None or (isinstance(x, float) and math.isnan(x)) or x is pd.NA:
        return None
    try:
        if pd.isna(x):
            return None
    except (TypeError, ValueError):
        pass
    return int(round(float(x))) if digits == 0 else round(float(x), digits)


def _date(x) -> str | None:
    return None if x is None or pd.isna(x) else pd.Timestamp(x).strftime("%Y-%m-%d")


def _group_records(df: pd.DataFrame, cols: list[str]) -> dict[str, list[dict]]:
    """user_id -> list of row dicts, preserving row order (one pass, no groupby)."""
    out: dict[str, list[dict]] = {}
    for uid, rec in zip(df["user_id"].tolist(), df[cols].to_dict("records")):
        out.setdefault(uid, []).append(rec)
    return out


def _rows(df: pd.DataFrame) -> dict[str, dict]:
    """index -> row dict, for O(1) lookups inside the assembly loop."""
    return df.to_dict("index")


def _equivalents(minutes: float) -> list[dict]:
    out = []
    for key, label, per in EQUIVALENTS:
        n = minutes / per
        if n >= 1:
            out.append({"key": key, "label": label, "value": int(n)})
    return out


def _highlights(uid, bw_rows, pw_rows, cb_rows, bigday_map, mb_map) -> dict:
    bw, pw, cb = bw_rows.get(uid), pw_rows.get(uid), cb_rows.get(uid)
    week = None
    if bw:
        start = pd.Timestamp(bw["week"])
        week = {
            "start": _date(start),
            "end": _date(start + pd.Timedelta(days=6)),
            "minutes": _num(bw["minutes"]),
            "sessions": _num(bw["sessions"]),
            "active_days": _num(bw["active_days"]),
            "days": [_num(x) for x in bw["days"]] if isinstance(bw.get("days"), list) else None,
        }
    months = [None] * 12
    for r in mb_map.get(uid, []):
        months[int(r["month"]) - 1] = {"date": _date(r["date"]), "minutes": _num(r["minutes"])}
    return {
        "best_week": week,
        "month_bests": months,
        "power_window": None if not pw else {
            "start_hour": _num(pw["start_hour"]),
            "end_hour": (_num(pw["start_hour"]) + 3) % 24,
            "minutes": _num(pw["minutes"]),
            "share": _num(pw["share"], 3),
        },
        "comeback": None if not cb or cb["gap_days"] < 1 else {
            "gap_days": _num(cb["gap_days"]),
            "returned_on": _date(cb["date"]),
            "minutes": _num(cb["minutes"]),
        },
        "big_days": _num(bigday_map.get(uid, 0)),
    }


def build_payloads(p: Prepared, today: pd.Timestamp | None = None) -> tuple[dict[str, dict], dict]:
    t = M.totals(p)
    ids = M.eligible(t)
    log.info("%d / %d users qualify for a %d Wrapped", len(ids), len(t), p.year)
    if len(ids) == 0:
        return {}, M.community(p, t, ids)

    d = M.daily(p)
    d = d[d["user_id"].isin(ids)]
    months = M.pivot_minutes(p, "month", range(1, 13)).reindex(ids, fill_value=0)
    weekdays = M.pivot_minutes(p, "dow", range(7)).reindex(ids, fill_value=0)
    hours = M.pivot_minutes(p, "hour", range(24)).reindex(ids, fill_value=0)
    heat = M.heatmap(p).reindex(ids, fill_value=0)
    chrono = M.chronotype(hours)
    runs = M.streak_in_year(d)
    cons = M.consistency(p, d, today).reindex(ids)
    labels = M.top_labels(p, t["focus_minutes"])
    sounds, silence = M.top_sounds(p)
    buddies = M.focus_buddies(p, ids)
    rank = M.ranks(t, ids)
    grow = M.growth(p, ids)
    firsts = M.first_sessions(p)
    comm = M.community(p, t, ids)
    rhy, sittings = M.rhythm(p)
    hl = M.highlights(p, d, hours)

    active_days = d.groupby("user_id").size().reindex(ids, fill_value=0)
    best = d.sort_values(["user_id", "minutes"], ascending=[True, False]).drop_duplicates("user_id").set_index("user_id")

    features = pd.DataFrame({
        "avg_session_minutes": t.loc[ids, "avg_session_minutes"],
        "deep_share": t.loc[ids, "deep_work_sessions"] / t.loc[ids, "sessions"].clip(lower=1),
        "consistency": cons["score"],
        "gini": cons["gini"],
        "active_days": active_days,
        "distinct_labels": t.loc[ids, "distinct_labels"],
        "completion_rate": t.loc[ids, "completion_rate"],
    })
    arch = M.archetypes(features)

    label_map = _group_records(labels[labels["user_id"].isin(ids)], ["name", "minutes", "sessions", "share"])
    sound_map = _group_records(sounds[sounds["user_id"].isin(ids)], ["name", "kind", "minutes", "sessions"])
    cal_map = _group_records(d.assign(date=d["date"].dt.strftime("%Y-%m-%d")), ["date", "minutes"])

    # Everything below is O(1) dict / array lookups — .loc in a loop is ~50x slower.
    users_df = p.users.set_index("user_id")
    users_df = users_df.astype(object).where(users_df.notna(), None)
    users = _rows(users_df)
    all_time_longest = p.streaks.drop_duplicates("user_id").set_index("user_id")["longest_streak"].to_dict()
    tot_rows = _rows(t.loc[ids])
    ch_rows = _rows(chrono)
    cons_rows = _rows(cons)
    rank_rows = _rows(rank)
    grow_rows = _rows(grow)
    arch_rows = _rows(arch)
    best_rows = _rows(best)
    run_rows = _rows(runs)
    first_rows = _rows(firsts)
    buddy_rows = _rows(buddies)
    rhy_rows = _rows(rhy)
    bw_rows = _rows(hl["best_week"]) if "best_week" in hl else {}
    pw_rows = _rows(hl["power"]) if "power" in hl else {}
    cb_rows = _rows(hl["comeback"]) if "comeback" in hl else {}
    bigday_map = hl["big_days"]["count"].to_dict() if "big_days" in hl else {}
    mb_map = _group_records(hl["month_bests"], ["month", "date", "minutes"]) if "month_bests" in hl else {}
    sit_rows = _rows(sittings)
    silence_map = silence.to_dict()
    pos = {uid: i for i, uid in enumerate(ids)}
    months_np = months.to_numpy()
    weekdays_np = weekdays.to_numpy()
    hours_np = hours.reindex(ids).to_numpy()
    heat_np = heat.to_numpy()
    days_np = active_days.reindex(ids).to_numpy()
    generated_at = datetime.now(timezone.utc).isoformat()

    payloads: dict[str, dict] = {}
    for uid in ids:
        i = pos[uid]
        u = users[uid]
        tot = tot_rows[uid]
        ch = ch_rows[uid]
        mrow = months_np[i]
        wrow = weekdays_np[i]
        top_m = int(mrow.argmax())
        top_w = int(wrow.argmax())
        a_key = arch_rows[uid]["archetype"]
        buddy = None
        b = buddy_rows.get(uid)
        if b and b["buddy_id"] in users:
            bu = users[b["buddy_id"]]
            buddy = {
                "user_id": b["buddy_id"],
                "name": bu["name"],
                "username": bu["username"],
                "avatar_url": bu["avatar_url"],
                "shared_minutes": _num(b["shared_minutes"]),
            }
        first = first_rows.get(uid)
        run = run_rows.get(uid)
        g = grow_rows[uid]
        c = cons_rows[uid]
        r = rank_rows[uid]
        bd = best_rows[uid]
        cal = cal_map.get(uid, [])
        rh = rhy_rows.get(uid)
        sit = sit_rows.get(uid)

        payloads[uid] = {
            "version": PIPELINE_VERSION,
            "year": p.year,
            "generated_at": generated_at,
            "user": {
                "id": uid,
                "name": u["name"],
                "username": u["username"],
                "avatar_url": u["avatar_url"],
                "time_zone": u["time_zone"],
            },
            "totals": {
                "focus_minutes": _num(tot["focus_minutes"]),
                "focus_hours": _num(tot["focus_minutes"] / 60, 1),
                "sessions": _num(tot["sessions"]),
                "completed_sessions": _num(tot["completed_sessions"]),
                "completion_rate": _num(tot["completion_rate"], 3),
                "active_days": _num(days_np[i]),
                "avg_session_minutes": _num(tot["avg_session_minutes"], 1),
                "longest_session_minutes": _num(tot["longest_session_minutes"]),
                "deep_work_sessions": _num(tot["deep_work_sessions"]),
                "break_minutes": _num(tot["break_minutes"]),
            },
            "equivalents": _equivalents(tot["focus_minutes"]),
            "months": [_num(x) for x in mrow],
            "top_month": {"month": top_m + 1, "name": MONTHS[top_m], "minutes": _num(mrow[top_m])},
            "weekdays": [_num(x) for x in wrow],
            "top_weekday": {"dow": top_w, "name": WEEKDAYS[top_w], "minutes": _num(wrow[top_w])},
            "hours": [_num(x) for x in hours_np[i]],
            "heatmap": [_num(x) for x in heat_np[i]],
            "chronotype": {
                "key": ch["chronotype"],
                "label": CHRONO[ch["chronotype"]][0],
                "blurb": CHRONO[ch["chronotype"]][1],
                "mean_hour": _num(ch["mean_hour"], 2),
                "peak_hour": _num(ch["peak_hour"]),
                "concentration": _num(ch["concentration"], 3),
            },
            "calendar": [[c_["date"], _num(c_["minutes"])] for c_ in cal],
            "best_day": {
                "date": _date(bd["date"]),
                "minutes": _num(bd["minutes"]),
                "sessions": _num(bd["sessions"]),
            },
            "streak": {
                "longest_in_year": _num(run["longest_run"]) if run is not None else 0,
                "start": _date(run["run_start"]) if run is not None else None,
                "end": _date(run["run_end"]) if run is not None else None,
                "all_time_longest": _num(all_time_longest.get(uid, 0)),
            },
            "consistency": {
                "score": _num(c["score"]),
                "active_week_share": _num(c["active_week_share"], 3),
                "weekly_cv": _num(c["weekly_cv"], 3),
                "gini": _num(c["gini"], 3),
            },
            "labels": [
                {"name": x["name"], "minutes": _num(x["minutes"]), "sessions": _num(x["sessions"]),
                 "share": _num(x["share"], 3)}
                for x in label_map.get(uid, [])
            ],
            "sounds": [
                {"name": x["name"], "kind": x["kind"], "minutes": _num(x["minutes"]), "sessions": _num(x["sessions"])}
                for x in sound_map.get(uid, [])
            ],
            "silence_share": _num(silence_map.get(uid, 0), 3),
            "breaks": None if rh is None else {
                "breaks_taken": _num(rh["breaks_taken"]),
                "break_minutes": _num(rh["break_minutes"]),
                "skipped_breaks": _num(rh["skipped_breaks"]),
                "skip_rate": _num(rh["skip_rate"], 3),
                "untimed_breaks": _num(rh["untimed_breaks"]),
                "median_untimed_gap": _num(rh["median_untimed_gap"], 1),
                "on_time_returns": _num(rh["on_time_returns"]),
                "on_time_rate": _num(rh["on_time_rate"], 3),
                "overruns": _num(rh["overruns"]),
                "median_overrun": _num(rh["median_overrun"], 1),
                "longest_overrun": _num(rh["longest_overrun"]),
                "vanished": _num(rh["vanished"]),
                "vanish_rate": _num(rh["vanish_rate"], 3),
                "style": {
                    "key": rh["style"],
                    "label": M.BREAK_STYLES[rh["style"]][0],
                    "blurb": M.BREAK_STYLES[rh["style"]][1],
                },
            },
            "sittings": None if sit is None else {
                "count": _num(rh["sittings"]) if rh else None,
                "avg_pomodoros": _num(rh["avg_pomodoros_per_sitting"], 1) if rh else None,
                "longest": {
                    "pomodoros": _num(sit["pomodoros"]),
                    "span_minutes": _num(sit["span_minutes"]),
                    "focus_minutes": _num(sit["focus_minutes"]),
                    "date": _date(sit["local_start"]),
                    "start_time": pd.Timestamp(sit["local_start"]).strftime("%H:%M"),
                },
            },
            "highlights": _highlights(uid, bw_rows, pw_rows, cb_rows, bigday_map, mb_map),
            "buddy": buddy,
            "rank": {
                "percentile": _num(r["percentile"], 4),
                "top_percent": _num(r["top_percent"]),
                "position": _num(r["position"]),
                "cohort_size": int(len(ids)),
            },
            "growth": {
                "prev_year_minutes": _num(g["prev_year_minutes"]),
                "change_pct": _num(g["change_pct"], 3),
            },
            "first_session": None if first is None else {
                "date": _date(first["local_start"]),
                "time": pd.Timestamp(first["local_start"]).strftime("%H:%M"),
                "name": first["session_name"] if pd.notna(first["session_name"]) else None,
            },
            "archetype": {
                "key": a_key,
                "title": M.ARCHETYPES[a_key][0],
                "blurb": M.ARCHETYPES[a_key][1],
                "traits": list(arch_rows[uid]["traits"]),
            },
            "community": comm,
        }
    return payloads, comm
