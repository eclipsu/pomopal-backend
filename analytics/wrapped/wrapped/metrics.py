"""Metrics: vectorized per-user statistics for one Wrapped year.

Every function takes the `Prepared` data and returns a DataFrame (or dict of
per-user lists) indexed by user_id, computed for *all* users at once with
groupby / pivot / numpy — no per-user Python loops in the math. `build.py`
stitches the results into JSON payloads.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from .config import (
    CHRONOTYPES, DEEP_WORK_MINUTES, MIN_FOCUS_MINUTES, MIN_SESSIONS, ON_TIME_GRACE, SITTING_GAP,
    SKIP_BREAK_GAP, TOP_LABELS, TOP_SOUNDS, VANISH_AFTER,
)
from .transform import Prepared


# ------------------------------------------------------------------ helpers

def _focus_buckets(p: Prepared, year: int | None = None) -> pd.DataFrame:
    b = p.buckets
    return b[b["is_focus"] & (b["year"] == (year or p.year))]


def _focus_sessions(p: Prepared) -> pd.DataFrame:
    s = p.sessions
    return s[s["is_focus"] & (s["local_year"] == p.year)]


def year_bounds(year: int, today: pd.Timestamp | None = None) -> tuple[pd.Timestamp, pd.Timestamp]:
    """First day of the year and the last day that has happened yet."""
    start = pd.Timestamp(year=year, month=1, day=1)
    end = pd.Timestamp(year=year, month=12, day=31)
    today = (today or pd.Timestamp.now()).normalize()
    return start, min(end, max(today, start))


def gini(x: np.ndarray) -> float:
    """Gini coefficient of a non-negative vector: 0 = perfectly even, 1 = all in one spot."""
    x = np.sort(np.asarray(x, dtype=float))
    n = x.size
    if n == 0 or x.sum() == 0:
        return 0.0
    cum = np.cumsum(x)
    return float((n + 1 - 2 * (cum / cum[-1]).sum()) / n)


# ------------------------------------------------------------------- totals

def totals(p: Prepared) -> pd.DataFrame:
    fb = _focus_buckets(p)
    fs = _focus_sessions(p)
    cur = p.buckets[p.buckets["year"] == p.year]

    focus_minutes = fb.groupby("user_id")["minutes"].sum()
    g = fs.assign(deep=fs["minutes"] >= DEEP_WORK_MINUTES).groupby("user_id")
    out = pd.DataFrame({
        "focus_minutes": focus_minutes,
        "sessions": g.size(),
        "completed_sessions": g["completed"].sum(),
        "avg_session_minutes": g["minutes"].mean(),
        "longest_session_minutes": g["minutes"].max(),
        "deep_work_sessions": g["deep"].sum(),
        "distinct_labels": g["label_key"].nunique(),
        "break_minutes": cur[~cur["is_focus"]].groupby("user_id")["minutes"].sum(),
    })
    out = out.fillna({"break_minutes": 0, "sessions": 0, "completed_sessions": 0,
                      "deep_work_sessions": 0, "distinct_labels": 0})
    out["completion_rate"] = (out["completed_sessions"] / out["sessions"].where(out["sessions"] > 0)).fillna(0)
    out["focus_minutes"] = out["focus_minutes"].fillna(0)
    return out


def eligible(t: pd.DataFrame) -> pd.Index:
    ok = (t["focus_minutes"] >= MIN_FOCUS_MINUTES) & (t["sessions"] >= MIN_SESSIONS)
    return t.index[ok]


# ----------------------------------------------------------- time patterns

def daily(p: Prepared) -> pd.DataFrame:
    """user_id, date, minutes, sessions — one row per active local day."""
    fb = _focus_buckets(p)
    d = fb.groupby(["user_id", "date"]).agg(
        minutes=("minutes", "sum"), sessions=("session_id", "nunique")
    )
    return d.reset_index()


def pivot_minutes(p: Prepared, column: str, values: range) -> pd.DataFrame:
    fb = _focus_buckets(p)
    m = fb.pivot_table(index="user_id", columns=column, values="minutes", aggfunc="sum", fill_value=0)
    return m.reindex(columns=list(values), fill_value=0)


def heatmap(p: Prepared) -> pd.DataFrame:
    """user_id x 168 (dow*24 + hour) matrix of focus minutes."""
    fb = _focus_buckets(p)
    cell = fb["dow"].astype(int) * 24 + fb["hour"].astype(int)
    m = fb.assign(cell=cell).pivot_table(index="user_id", columns="cell", values="minutes",
                                         aggfunc="sum", fill_value=0)
    return m.reindex(columns=range(168), fill_value=0)


def chronotype(hours: pd.DataFrame) -> pd.DataFrame:
    """Minute-weighted circular mean of local focus hour -> chronotype bucket.

    A plain average breaks for night owls (23:00 and 01:00 average to noon), so
    hours are mapped onto the unit circle first.
    """
    w = hours.to_numpy(dtype=float)
    theta = (np.arange(24) + 0.5) / 24 * 2 * np.pi
    x = (w * np.cos(theta)).sum(1)
    y = (w * np.sin(theta)).sum(1)
    mean_hour = (np.arctan2(y, x) % (2 * np.pi)) / (2 * np.pi) * 24
    # Resultant length: 1 = always the same hour, 0 = spread around the clock.
    concentration = np.hypot(x, y) / np.maximum(w.sum(1), 1)

    key = np.empty(len(w), dtype=object)
    for lo, hi, k, *_ in CHRONOTYPES:
        h = np.where(mean_hour < 5, mean_hour + 24, mean_hour)
        key[(h >= lo) & (h < hi)] = k
    return pd.DataFrame({
        "mean_hour": mean_hour,
        "concentration": concentration,
        "chronotype": key,
        "peak_hour": w.argmax(1),
    }, index=hours.index)


# ------------------------------------------------------------- streaks

def streak_in_year(d: pd.DataFrame) -> pd.DataFrame:
    """Longest run of consecutive active days within the year, per user.

    Classic gaps-and-islands: consecutive days share (date - row_number)."""
    if d.empty:
        return pd.DataFrame(columns=["longest_run", "run_start", "run_end"])
    d = d.sort_values(["user_id", "date"])
    rn = d.groupby("user_id").cumcount()
    island = d["date"] - pd.to_timedelta(rn, unit="D")
    runs = d.assign(island=island).groupby(["user_id", "island"]).agg(
        length=("date", "size"), run_start=("date", "min"), run_end=("date", "max")
    ).reset_index()
    best = runs.sort_values(["user_id", "length", "run_start"], ascending=[True, False, False])
    best = best.drop_duplicates("user_id").set_index("user_id")
    return best.rename(columns={"length": "longest_run"})[["longest_run", "run_start", "run_end"]]


# ---------------------------------------------------------- consistency

def consistency(p: Prepared, d: pd.DataFrame, today: pd.Timestamp | None = None) -> pd.DataFrame:
    """How evenly focus was spread across the weeks a user was around.

    - active_week_share: weeks with any focus / weeks since their first session
    - weekly_cv: coefficient of variation of weekly minutes over that span
    - gini: inequality of minutes across active days (high = bursty)
    - score: 0-100 blend, higher = steadier
    """
    start, last_day = year_bounds(p.year, today)
    n_weeks = int((last_day - start).days // 7) + 1
    if d.empty:
        return pd.DataFrame(columns=["active_week_share", "weekly_cv", "gini", "score"])

    week = ((d["date"] - start).dt.days // 7).clip(upper=n_weeks - 1)
    wk = d.assign(week=week).pivot_table(index="user_id", columns="week", values="minutes",
                                         aggfunc="sum", fill_value=0)
    wk = wk.reindex(columns=range(n_weeks), fill_value=0)
    m = wk.to_numpy(dtype=float)

    first = (m > 0).argmax(1)
    span_mask = np.arange(n_weeks)[None, :] >= first[:, None]
    span = span_mask.sum(1)
    active = ((m > 0) & span_mask).sum(1)
    masked = np.where(span_mask, m, np.nan)
    mean = np.nanmean(masked, 1)
    std = np.nanstd(masked, 1)
    cv = np.divide(std, mean, out=np.zeros_like(mean), where=mean > 0)

    g = d.groupby("user_id")["minutes"].apply(lambda x: gini(x.to_numpy())).reindex(wk.index)

    share = active / np.maximum(span, 1)
    # Short spans are noisy; shrink toward neutral until ~8 weeks of history.
    confidence = np.minimum(span / 8, 1)
    raw = share * np.exp(-0.5 * cv) * (1 - 0.5 * g.to_numpy())
    score = 100 * (confidence * raw + (1 - confidence) * 0.5)
    return pd.DataFrame({
        "active_week_share": share,
        "weekly_cv": cv,
        "gini": g.to_numpy(),
        "score": np.clip(score, 0, 100).round(),
    }, index=wk.index)


# ---------------------------------------------------------- labels/sounds

def top_labels(p: Prepared, focus_minutes: pd.Series) -> pd.DataFrame:
    fs = _focus_sessions(p).dropna(subset=["label_key"])
    if fs.empty:
        return pd.DataFrame(columns=["user_id", "name", "minutes", "sessions", "share", "rank"])
    fs = fs.sort_values("local_start")
    g = fs.groupby(["user_id", "label_key"])
    lab = g.agg(minutes=("minutes", "sum"), sessions=("session_id", "size"),
                name=("session_name", "last")).reset_index()
    lab["name"] = lab["name"].str.strip()
    lab["share"] = lab["minutes"] / lab["user_id"].map(focus_minutes).clip(lower=1)
    lab = lab.sort_values(["user_id", "minutes"], ascending=[True, False])
    lab["rank"] = lab.groupby("user_id").cumcount() + 1
    return lab[lab["rank"] <= TOP_LABELS]


def top_sounds(p: Prepared) -> tuple[pd.DataFrame, pd.Series]:
    fs = _focus_sessions(p)
    total = fs.groupby("user_id")["minutes"].sum()
    silent = fs[fs["sound_kind"].eq("none") | fs["sound_name"].isna()].groupby("user_id")["minutes"].sum()
    silence_share = (silent.reindex(total.index, fill_value=0) / total.clip(lower=1)).rename("silence_share")

    snd = fs[fs["sound_kind"].ne("none") & fs["sound_name"].notna()]
    if snd.empty:
        return pd.DataFrame(columns=["user_id", "name", "kind", "minutes", "sessions", "rank"]), silence_share
    agg = snd.groupby(["user_id", "sound_name", "sound_kind"]).agg(
        minutes=("minutes", "sum"), sessions=("session_id", "size")
    ).reset_index().rename(columns={"sound_name": "name", "sound_kind": "kind"})
    agg = agg.sort_values(["user_id", "minutes"], ascending=[True, False])
    agg["rank"] = agg.groupby("user_id").cumcount() + 1
    return agg[agg["rank"] <= TOP_SOUNDS], silence_share


# ---------------------------------------------------------------- breaks

BREAK_STYLES = {
    "skipper": ("The Break Skipper", "Timer ends, next one starts. Breaks are for other people."),
    "stretcher": ("The Break Stretcher", "\"Five more minutes\" — your breaks have a way of growing."),
    "vanisher": ("The Vanisher", "You'd step away for a break... and sometimes the break won."),
    "freestyler": ("The Freestyler", "You rest on your own clock — off the timer, but you always come back."),
    "by_the_book": ("By the Book", "Work, rest, repeat. You take your breaks and come back on time."),
}


def rhythm(p: Prepared) -> tuple[pd.DataFrame, pd.DataFrame]:
    """What happens *between* pomodoros, per user.

    Walks each user's sessions (focus + breaks) in time order:
      pomodoro -> pomodoro    gap <= SKIP_BREAK_GAP: break skipped (back-to-back)
                              gap <= SITTING_GAP:    took an untimed break
      break -> next pomodoro  back within planned + grace: on time
                              later (<= VANISH_AFTER):    overran by N minutes
                              never / later than that:    vanished
    Pomodoros chained by gaps <= SITTING_GAP form a "sitting".
    Returns (per-user stats, per-user longest sitting).
    """
    s = p.sessions[p.sessions["local_year"] == p.year]
    s = s[["user_id", "started_at", "minutes", "planned_minutes", "is_focus", "local_start"]]
    s = s.sort_values(["user_id", "started_at"]).reset_index(drop=True)
    s["end"] = s["started_at"] + pd.to_timedelta(s["minutes"], unit="m")
    g = s.groupby("user_id", sort=False)
    nxt_start = g["started_at"].shift(-1)
    nxt_focus = g["is_focus"].shift(-1).astype("boolean")
    gap = (nxt_start - s["end"]).dt.total_seconds() / 60

    # Start of the next *pomodoro* after each row (skips over break rows).
    pstart = s["started_at"].where(s["is_focus"])
    next_pomo = pstart.groupby(s["user_id"]).shift(-1)
    next_pomo = next_pomo.groupby(s["user_id"]).bfill()

    focus = s["is_focus"].to_numpy()
    p2p = focus & nxt_focus.fillna(False).to_numpy()
    skipped = p2p & (gap <= SKIP_BREAK_GAP).to_numpy()
    untimed = p2p & ((gap > SKIP_BREAK_GAP) & (gap <= SITTING_GAP)).to_numpy()

    brk = ~focus
    back_after = ((next_pomo - s["started_at"]).dt.total_seconds() / 60).to_numpy()
    planned = s["planned_minutes"].clip(lower=1).to_numpy()
    returned = brk & (back_after <= VANISH_AFTER)
    vanished = brk & ~returned
    overrun = np.where(returned, back_after - planned, np.nan)
    on_time = returned & (overrun <= ON_TIME_GRACE)
    over = returned & (overrun > ON_TIME_GRACE)
    gap_np = gap.to_numpy()

    f = pd.DataFrame({
        "user_id": s["user_id"],
        "is_break": brk,
        "break_min": np.where(brk, s["minutes"], 0.0),
        "skipped": skipped,
        "untimed": untimed,
        "untimed_gap": np.where(untimed, gap_np, np.nan),
        "on_time": on_time,
        "over": over,
        "overrun": np.where(over, overrun, np.nan),
        "vanished": vanished,
    })
    a = f.groupby("user_id").agg(
        breaks_taken=("is_break", "sum"),
        break_minutes=("break_min", "sum"),
        skipped_breaks=("skipped", "sum"),
        untimed_breaks=("untimed", "sum"),
        median_untimed_gap=("untimed_gap", "median"),
        on_time_returns=("on_time", "sum"),
        overruns=("over", "sum"),
        median_overrun=("overrun", "median"),
        longest_overrun=("overrun", "max"),
        vanished=("vanished", "sum"),
    )
    transitions = a["skipped_breaks"] + a["untimed_breaks"] + a["breaks_taken"]
    a["skip_rate"] = a["skipped_breaks"] / transitions.where(transitions > 0)
    a["vanish_rate"] = a["vanished"] / a["breaks_taken"].where(a["breaks_taken"] > 0)
    a["on_time_rate"] = a["on_time_returns"] / a["breaks_taken"].where(a["breaks_taken"] > 0)

    # Style: the most pronounced habit wins.
    style = pd.Series("by_the_book", index=a.index)
    style[(a["untimed_breaks"] > a["breaks_taken"]) & (a["untimed_breaks"] >= 5)] = "freestyler"
    style[(a["overruns"] >= 3) & (a["median_overrun"] >= 10)] = "stretcher"
    style[(a["vanished"] >= 3) & (a["vanish_rate"] >= 0.3)] = "vanisher"
    style[(a["skip_rate"] >= 0.5) & (a["skipped_breaks"] >= 5)] = "skipper"
    a["style"] = style

    # Sittings: chains of pomodoros with gaps <= SITTING_GAP (breaks in between allowed).
    pomo = s[s["is_focus"]].copy()
    pg = pomo.groupby("user_id", sort=False)
    prev_end = pg["end"].shift(1)
    new_sitting = (prev_end.isna() | ((pomo["started_at"] - prev_end).dt.total_seconds() / 60 > SITTING_GAP))
    pomo["sitting"] = new_sitting.groupby(pomo["user_id"]).cumsum()
    sit = pomo.groupby(["user_id", "sitting"]).agg(
        pomodoros=("started_at", "size"),
        start=("started_at", "min"),
        end=("end", "max"),
        local_start=("local_start", "min"),
        focus_minutes=("minutes", "sum"),
    ).reset_index()
    sit["span_minutes"] = (sit["end"] - sit["start"]).dt.total_seconds() / 60
    a["sittings"] = sit.groupby("user_id").size()
    a["avg_pomodoros_per_sitting"] = sit.groupby("user_id")["pomodoros"].mean()
    # Longest by real focus, not timer count — six abandoned 5-minute timers aren't a marathon.
    longest = (sit.sort_values(["user_id", "focus_minutes", "pomodoros"], ascending=[True, False, False])
               .drop_duplicates("user_id").set_index("user_id"))
    return a, longest[["pomodoros", "span_minutes", "focus_minutes", "local_start"]]


# ----------------------------------------------------------- highlights

BIG_DAY_MINUTES = 240


def highlights(p: Prepared, d: pd.DataFrame, hours: pd.DataFrame) -> dict[str, pd.DataFrame]:
    """The "I'm proud of you" moments, all vectorized over every user:

    - best_week:   the Monday-to-Sunday week with the most focus (+ its 7 daily totals)
    - month_bests: the single best day inside each month
    - power:       the 3-hour window of the day (wrapping midnight) holding the most focus
    - comeback:    the longest gap between two active days, and the day they came back
    - big_days:    days with 4h+ of focus
    """
    out: dict[str, pd.DataFrame] = {}
    if d.empty:
        return out
    d = d.sort_values(["user_id", "date"])

    # Weeks: Monday as the start, labelled by that Monday.
    week = d["date"] - pd.to_timedelta(d["date"].dt.day_of_week, unit="D")
    wk = d.assign(week=week)
    weekly = wk.groupby(["user_id", "week"]).agg(
        minutes=("minutes", "sum"), sessions=("sessions", "sum"), active_days=("date", "size")
    ).reset_index()
    best_w = weekly.sort_values(["user_id", "minutes"], ascending=[True, False]).drop_duplicates("user_id")
    # Daily minutes Mon..Sun for each user's best week.
    days = wk.merge(best_w[["user_id", "week"]], on=["user_id", "week"])
    days = days.assign(dow=days["date"].dt.day_of_week).pivot_table(
        index="user_id", columns="dow", values="minutes", aggfunc="sum", fill_value=0
    ).reindex(columns=range(7), fill_value=0)
    best_w = best_w.set_index("user_id")
    best_w["days"] = pd.Series({u: days.loc[u].tolist() for u in days.index})
    out["best_week"] = best_w

    # Best day per month.
    mb = d.assign(month=d["date"].dt.month)
    mb = mb.sort_values(["user_id", "month", "minutes"], ascending=[True, True, False]).drop_duplicates(["user_id", "month"])
    out["month_bests"] = mb[["user_id", "month", "date", "minutes"]]

    # Power window: best 3 consecutive hours on a 24h circle.
    h = hours.to_numpy(dtype=float)
    win = h + np.roll(h, -1, axis=1) + np.roll(h, -2, axis=1)
    start = win.argmax(1)
    total = h.sum(1)
    out["power"] = pd.DataFrame({
        "start_hour": start,
        "minutes": win.max(1),
        "share": np.divide(win.max(1), total, out=np.zeros_like(total), where=total > 0),
    }, index=hours.index)

    # Comeback: longest gap between consecutive active days, and the return day.
    prev = d.groupby("user_id")["date"].shift(1)
    gap = (d["date"] - prev).dt.days - 1
    cb = d.assign(gap_days=gap).dropna(subset=["gap_days"])
    cb = cb.sort_values(["user_id", "gap_days", "date"], ascending=[True, False, True]).drop_duplicates("user_id")
    out["comeback"] = cb.set_index("user_id")[["gap_days", "date", "minutes"]]

    out["big_days"] = (d[d["minutes"] >= BIG_DAY_MINUTES].groupby("user_id").size()).to_frame("count")
    return out


# ---------------------------------------------------------------- social

def focus_buddies(p: Prepared, users: pd.Index) -> pd.DataFrame:
    """For each user, the accepted friend they focused *at the same time* with most.

    Exact interval overlap: friend pairs are joined to both people's sessions on
    shared UTC days, overlap = max(0, min(end) - max(start)). A user's own
    sessions never overlap each other, so summing pair overlaps is exact.
    """
    cols = ["user_id", "buddy_id", "shared_minutes"]
    f = p.friendships
    if f.empty:
        return pd.DataFrame(columns=cols).set_index("user_id")

    fs = _focus_sessions(p)
    # Work in integer space: UUID strings make the joins below ~20x slower.
    codes = pd.Index(pd.unique(pd.concat([fs["user_id"], f["user_a"], f["user_b"]])))
    a = codes.get_indexer(f["user_a"])
    b = codes.get_indexer(f["user_b"])
    pairs = pd.DataFrame({"a": np.r_[a, b], "b": np.r_[b, a]}).drop_duplicates()
    pairs = pairs[pairs["a"].isin(codes.get_indexer(users))]

    ns_per_min = 60 * 10**9
    start = pd.DatetimeIndex(fs["started_at"]).as_unit("ns").asi8
    end = start + (fs["minutes"].to_numpy() * ns_per_min).astype(np.int64)
    sess = pd.DataFrame({
        "uid": codes.get_indexer(fs["user_id"]),
        "sid": np.arange(len(fs), dtype=np.int64),
        "s": start,
        "e": end,
        "day": start // (86_400 * 10**9),
    })
    # A session may span two UTC days; index it under both so it can match either.
    end_day = (end - 1) // (86_400 * 10**9)
    spill = sess[end_day != sess["day"]].assign(day=end_day[end_day != sess["day"]])
    keyed = pd.concat([sess, spill], ignore_index=True)

    left = pairs.merge(keyed, left_on="a", right_on="uid")
    both = left.merge(keyed, left_on=["b", "day"], right_on=["uid", "day"], suffixes=("", "_b"))
    if both.empty:
        return pd.DataFrame(columns=cols).set_index("user_id")
    pair_key = both["sid"].to_numpy() * len(fs) + both["sid_b"].to_numpy()
    both = both[~pd.Series(pair_key).duplicated().to_numpy()]

    lo = np.maximum(both["s"].to_numpy(), both["s_b"].to_numpy())
    hi = np.minimum(both["e"].to_numpy(), both["e_b"].to_numpy())
    overlap = np.clip(hi - lo, 0, None) / ns_per_min

    shared = pd.DataFrame({"a": both["a"].to_numpy(), "b": both["b"].to_numpy(), "overlap": overlap})
    shared = shared.groupby(["a", "b"], sort=False)["overlap"].sum().reset_index()
    shared = shared[shared["overlap"] >= 25]
    best = shared.sort_values(["a", "overlap"], ascending=[True, False]).drop_duplicates("a")
    return pd.DataFrame({
        "user_id": codes[best["a"].to_numpy()],
        "buddy_id": codes[best["b"].to_numpy()],
        "shared_minutes": best["overlap"].to_numpy(),
    }).set_index("user_id")


# ----------------------------------------------------------- comparison

def ranks(t: pd.DataFrame, ids: pd.Index) -> pd.DataFrame:
    """Percentile of focus time among everyone who earned a Wrapped."""
    fm = t.loc[ids, "focus_minutes"]
    pct = fm.rank(pct=True, method="max")
    # Position 1 = most focus. "Top X%" is position / cohort, so #1 of 16 is
    # top 7% — not top 1%, which a tiny cohort can't honestly claim.
    position = fm.rank(ascending=False, method="min").astype(int)
    top = np.ceil(position / len(ids) * 100).clip(1, 100).astype(int)
    return pd.DataFrame({"percentile": pct, "position": position, "top_percent": top}, index=ids)


def growth(p: Prepared, ids: pd.Index) -> pd.DataFrame:
    prev = _focus_buckets(p, p.year - 1).groupby("user_id")["minutes"].sum()
    cur = _focus_buckets(p).groupby("user_id")["minutes"].sum()
    prev = prev.reindex(ids, fill_value=0)
    cur = cur.reindex(ids, fill_value=0)
    change = ((cur - prev) / prev.where(prev > 0)).replace([np.inf, -np.inf], np.nan)
    return pd.DataFrame({"prev_year_minutes": prev, "change_pct": change})


def first_sessions(p: Prepared) -> pd.DataFrame:
    fs = _focus_sessions(p).sort_values("local_start").drop_duplicates("user_id")
    out = fs.set_index("user_id")[["local_start", "session_name"]].copy()
    # "Untitled Session" isn't a name worth showing back to anyone.
    out.loc[fs.set_index("user_id")["label_key"].isna(), "session_name"] = pd.NA
    return out


# ------------------------------------------------------------ archetype

ARCHETYPES = {
    "deep_diver": ("The Deep Diver", "You don't dip in — you go under. Long, unbroken blocks are your thing."),
    "metronome": ("The Metronome", "Week in, week out, same rhythm. Consistency is your superpower."),
    "sprinter": ("The Sprinter", "Quiet stretches, then huge bursts when it counts. You peak on demand."),
    "marathoner": ("The Marathoner", "You showed up more days than almost anyone. Volume wins."),
    "explorer": ("The Explorer", "Subjects, projects, side quests — you spread your focus wide."),
    "finisher": ("The Finisher", "When you start a timer, you finish it. Almost every single time."),
}

TRAITS = {
    "deep_diver": "Long sessions",
    "metronome": "Steady weekly rhythm",
    "sprinter": "Big burst days",
    "marathoner": "Shows up daily",
    "explorer": "Wide range of subjects",
    "finisher": "Finishes what they start",
}


def archetypes(features: pd.DataFrame) -> pd.DataFrame:
    """Rank every behavioural feature against the cohort; the user's archetype
    is whichever trait they're most extreme in *relative to everyone else*."""
    f = pd.DataFrame(index=features.index)
    f["deep_diver"] = features["avg_session_minutes"] + 30 * features["deep_share"]
    f["metronome"] = features["consistency"]
    f["sprinter"] = features["gini"]
    f["marathoner"] = features["active_days"]
    f["explorer"] = features["distinct_labels"]
    f["finisher"] = features["completion_rate"]
    pct = f.rank(pct=True)
    if len(pct) < 5:  # tiny cohorts: percentiles are meaningless, fall back to sane defaults
        pct = pct.fillna(0.5)
    key = pct.idxmax(axis=1)
    traits = pct.apply(lambda r: [TRAITS[k] for k in r.sort_values(ascending=False).index[:3] if r[k] >= 0.6], axis=1)
    return pd.DataFrame({"archetype": key, "traits": traits, "archetype_score": pct.max(axis=1)})


# ------------------------------------------------------------ community

def community(p: Prepared, t: pd.DataFrame, ids: pd.Index) -> dict:
    fb = _focus_buckets(p)
    by_hour = fb.groupby("hour")["minutes"].sum().reindex(range(24), fill_value=0)
    return {
        "focusers": int(len(ids)),
        "total_hours": int(round(t["focus_minutes"].sum() / 60)),
        "total_sessions": int(t["sessions"].sum()),
        "busiest_hour": int(by_hour.idxmax()) if by_hour.sum() else None,
        "median_hours": round(float(t.loc[ids, "focus_minutes"].median() / 60), 1) if len(ids) else 0,
    }
