import json

import numpy as np
import pandas as pd
import pytest

from wrapped import metrics as M
from wrapped import synthetic
from wrapped.build import build_payloads
from wrapped.extract import RawData, normalize
from wrapped.transform import prepare

ALICE = "00000000-0000-0000-0000-00000000000a"
BOB = "00000000-0000-0000-0000-00000000000b"
CAROL = "00000000-0000-0000-0000-00000000000c"


def raw(sessions, users=None, friends=()):
    users = users or [(ALICE, "UTC"), (BOB, "UTC"), (CAROL, "UTC")]
    rows = []
    for i, (uid, start, minutes, *rest) in enumerate(sessions):
        name = rest[0] if rest else "Calculus"
        kind = rest[1] if len(rest) > 1 else "pomodoro"
        st = pd.Timestamp(start, tz="UTC")
        rows.append({
            "session_id": f"s{i}", "user_id": uid, "type": kind, "session_name": name,
            "planned_minutes": minutes, "actual_minutes": minutes, "started_at": st,
            "ended_at": st + pd.Timedelta(minutes=minutes), "completed": True,
            "sound_kind": "library", "sound_name": "Rain",
        })
    return normalize(RawData(
        users=pd.DataFrame([{"user_id": u, "name": u[-1], "username": u[-1], "avatar_url": None,
                             "time_zone": tz, "created_at": "2025-01-01T00:00:00Z"} for u, tz in users]),
        sessions=pd.DataFrame(rows),
        streaks=pd.DataFrame([{"user_id": u, "longest_streak": 3} for u, _ in users]),
        friendships=pd.DataFrame(list(friends), columns=["user_a", "user_b"]),
    ))


def test_session_crossing_midnight_is_split_between_days():
    p = prepare(raw([(ALICE, "2026-03-10 23:40", 50)]), 2026)
    d = M.daily(p).set_index("date")["minutes"]
    assert d[pd.Timestamp("2026-03-10")] == pytest.approx(20)
    assert d[pd.Timestamp("2026-03-11")] == pytest.approx(30)


def test_new_years_eve_session_counts_in_both_years():
    p = prepare(raw([(ALICE, "2025-12-31 23:30", 60)]), 2026)
    by_year = p.buckets.groupby("year")["minutes"].sum()
    assert by_year[2025] == pytest.approx(30)
    assert by_year[2026] == pytest.approx(30)


def test_year_boundary_uses_local_time():
    # 03:00 UTC on Jan 1 is still Dec 31 in Chicago -> belongs to 2025.
    data = raw([(ALICE, "2026-01-01 03:00", 25)], users=[(ALICE, "America/Chicago")])
    p = prepare(data, 2026)
    assert p.buckets["year"].tolist() == [2025]
    assert p.buckets["hour"].tolist() == [21]


def test_unknown_time_zone_falls_back():
    p = prepare(raw([(ALICE, "2026-05-01 12:00", 25)], users=[(ALICE, "Mars/Olympus")]), 2026)
    assert p.users["time_zone"].iloc[0] == "America/Chicago"


def test_breaks_are_not_focus():
    p = prepare(raw([(ALICE, "2026-05-01 12:00", 25), (ALICE, "2026-05-01 12:25", 5, None, "short_break")]), 2026)
    t = M.totals(p)
    assert t.loc[ALICE, "focus_minutes"] == 25
    assert t.loc[ALICE, "break_minutes"] == 5
    assert t.loc[ALICE, "sessions"] == 1


def test_longest_streak_islands():
    days = ["2026-02-01", "2026-02-02", "2026-02-03", "2026-02-10", "2026-02-11"]
    p = prepare(raw([(ALICE, f"{d} 10:00", 25) for d in days]), 2026)
    r = M.streak_in_year(M.daily(p)).loc[ALICE]
    assert r["longest_run"] == 3
    assert r["run_start"] == pd.Timestamp("2026-02-01")


def test_chronotype_wraps_around_midnight():
    # 23:00 and 01:00 must average to midnight (night owl), not noon.
    s = [(ALICE, f"2026-04-{d:02d} 23:00", 25) for d in range(1, 10)]
    s += [(ALICE, f"2026-04-{d:02d} 01:00", 25) for d in range(1, 10)]
    p = prepare(raw(s), 2026)
    ch = M.chronotype(M.pivot_minutes(p, "hour", range(24))).loc[ALICE]
    assert ch["chronotype"] == "night_owl"
    assert ch["mean_hour"] < 1 or ch["mean_hour"] > 23


def test_focus_buddy_uses_exact_overlap():
    s = [
        (ALICE, "2026-06-01 10:00", 60),
        (BOB, "2026-06-01 10:30", 60),   # 30 min overlap with Alice
        (CAROL, "2026-06-01 10:50", 25),  # 10 min overlap with Alice
        (ALICE, "2026-06-02 10:00", 50),
        (BOB, "2026-06-02 10:00", 50),   # 50 min overlap
    ]
    p = prepare(raw(s, friends=[(ALICE, BOB), (CAROL, ALICE)]), 2026)
    b = M.focus_buddies(p, pd.Index([ALICE, BOB, CAROL]))
    assert b.loc[ALICE, "buddy_id"] == BOB
    assert b.loc[ALICE, "shared_minutes"] == pytest.approx(80)
    assert b.loc[BOB, "buddy_id"] == ALICE
    assert CAROL not in b.index  # 10 shared minutes is below the threshold


def test_gini_bounds():
    assert M.gini(np.array([5, 5, 5, 5])) == pytest.approx(0)
    assert M.gini(np.array([0, 0, 0, 100])) == pytest.approx(0.75)
    assert M.gini(np.array([])) == 0


def test_label_grouping_is_case_and_space_insensitive():
    s = [(ALICE, "2026-07-01 10:00", 25, "Organic  Chem"), (ALICE, "2026-07-02 10:00", 25, " organic chem"),
         (ALICE, "2026-07-03 10:00", 25, "Untitled Session")]
    p = prepare(raw(s), 2026)
    lab = M.top_labels(p, M.totals(p)["focus_minutes"])
    assert len(lab) == 1
    assert lab.iloc[0]["minutes"] == 50
    assert lab.iloc[0]["name"] == "organic chem"  # most recent spelling wins


def test_payloads_respect_eligibility_and_are_json():
    s = [(ALICE, f"2026-08-{d:02d} 09:00", 30) for d in range(1, 6)]
    s += [(BOB, "2026-08-01 09:00", 25)]  # too little for a Wrapped
    payloads, community = build_payloads(prepare(raw(s), 2026), today=pd.Timestamp("2026-12-31"))
    assert set(payloads) == {ALICE}
    pa = payloads[ALICE]
    json.dumps(pa, allow_nan=False)  # strict JSON: no NaN sneaks through
    assert pa["totals"]["focus_minutes"] == 150
    assert pa["totals"]["active_days"] == 5
    assert pa["top_month"]["name"] == "August"
    assert len(pa["hours"]) == 24 and len(pa["heatmap"]) == 168
    assert sum(pa["months"]) == 150
    assert pa["streak"]["longest_in_year"] == 5
    assert community["focusers"] == 1


def test_synthetic_end_to_end_is_strict_json():
    data = synthetic.generate(2026, n_users=40, seed=1)
    payloads, _ = build_payloads(prepare(data, 2026))
    assert len(payloads) > 10
    for p in payloads.values():
        json.dumps(p, allow_nan=False)
        assert sum(p["months"]) == pytest.approx(p["totals"]["focus_minutes"], abs=12)
        assert 1 <= p["rank"]["top_percent"] <= 100


def test_rank_is_honest_for_small_cohorts():
    t = pd.DataFrame({"focus_minutes": [500, 300, 100, 50]}, index=list("abcd"))
    r = M.ranks(t, t.index)
    assert r.loc["a", "position"] == 1
    assert r.loc["a", "top_percent"] == 25  # #1 of 4, not "top 1%"
    assert r.loc["d", "top_percent"] == 100


def test_rhythm_classifies_what_happens_between_pomodoros():
    s = [
        (ALICE, "2026-03-02 10:00", 25),
        (ALICE, "2026-03-02 10:25", 25),                   # back-to-back: break skipped
        (ALICE, "2026-03-02 10:50", 5, None, "short_break"),
        (ALICE, "2026-03-02 11:20", 25),                   # 5-min break, back after 30 -> overran 25
        (ALICE, "2026-03-02 11:45", 5, None, "short_break"),  # never came back -> vanished
        (ALICE, "2026-03-03 09:00", 25),                   # next day = new sitting
        (BOB, "2026-03-02 09:00", 25),
        (BOB, "2026-03-02 09:25", 5, None, "short_break"),
        (BOB, "2026-03-02 09:31", 25),                     # back 1 min late -> on time
        (BOB, "2026-03-02 10:10", 25),                     # 14-min gap, no break timer -> untimed break
    ]
    r, longest = M.rhythm(prepare(raw(s), 2026))
    a, b = r.loc[ALICE], r.loc[BOB]
    assert a["skipped_breaks"] == 1
    assert a["breaks_taken"] == 2 and a["break_minutes"] == 10
    assert a["overruns"] == 1 and a["median_overrun"] == pytest.approx(25)
    assert a["vanished"] == 1
    assert a["sittings"] == 2
    assert longest.loc[ALICE, "pomodoros"] == 3
    assert b["on_time_returns"] == 1 and b["overruns"] == 0 and b["vanished"] == 0
    assert b["untimed_breaks"] == 1 and b["median_untimed_gap"] == pytest.approx(14)


def test_break_skipper_style():
    start = pd.Timestamp("2026-03-02 09:00")
    s = [(ALICE, str(start + pd.Timedelta(minutes=25 * i)), 25) for i in range(8)]
    r, _ = M.rhythm(prepare(raw(s), 2026))
    assert r.loc[ALICE, "skipped_breaks"] == 7
    assert r.loc[ALICE, "style"] == "skipper"


def test_highlights_week_month_power_comeback():
    s = [
        (ALICE, "2026-03-02 21:00", 60),  # Mon
        (ALICE, "2026-03-03 21:00", 120),  # Tue  -> best week Mar 2-8 = 180 min
        (ALICE, "2026-03-20 22:00", 30),  # 16 days away, then back
        (ALICE, "2026-04-05 09:00", 125),  # big day (250 min), best of April, 15 days away
        (ALICE, "2026-04-05 11:05", 125),
    ]
    p = prepare(raw(s), 2026)
    d = M.daily(p)
    hours = M.pivot_minutes(p, "hour", range(24))
    hl = M.highlights(p, d, hours)
    w = hl["best_week"].loc[ALICE]
    assert pd.Timestamp(w["week"]) == pd.Timestamp("2026-03-30")  # 250 > 180
    assert w["days"][6] == 250  # Sunday Apr 5
    mb = hl["month_bests"].set_index("month")
    assert mb.loc[3, "minutes"] == 120 and mb.loc[4, "minutes"] == 250
    assert hl["comeback"].loc[ALICE, "gap_days"] == 16
    assert hl["comeback"].loc[ALICE, "date"] == pd.Timestamp("2026-03-20")
    assert hl["big_days"].loc[ALICE, "count"] == 1
    pw = hl["power"].loc[ALICE]
    assert pw["start_hour"] in (20, 21)  # 21:00-23:00 evenings (210 min) beat the 180-min morning
