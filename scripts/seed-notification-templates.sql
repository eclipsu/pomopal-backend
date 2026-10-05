-- Realistic notification templates for every type the scheduler actually sends.
-- Idempotent: inserts by name, never modifies existing rows.
-- Apply: node scripts/apply-sql.js scripts/seed-notification-templates.sql
--
-- Context each type receives (besides {{username}}):
--   streak_update   weekly recap: streak, today
--                   at-risk (routed here, evening of grace day 1 / last grace
--                   day): streak, isLastChance, daysAway,
--                   graceDays, graceDaysRemaining
--   streak_milestone  streak (3, 7, 14, 30, 50, 100)
--   daily_nudge       streak, completedSessions
--   comeback          daysAway
--   focus_complete    sessionCount (1, 3, 5, 8) — in-app only
--   daily_goal        minutes, goal — in-app only
--   weekly_rank       weekMinutes, weekSessions (last 7 days), rank ('' if unranked)
--   rank_passed       otherName, direction ('you_passed' | 'passed_you'), minutes
--   global_top        rank (1–5)
--   focus_insights    bestWindow, bestWindowRate, otherWindowRate, windowIsClear,
--                     currentLength, recommendedLength, lengthDelta,
--                     lengthAdvice, completionRate, sessionsAnalyzed, quitMinute
--
-- No "<" in bodies: the renderer strips anything that looks like an HTML tag.
--
-- streak_update is shared by the Sunday recap and the at-risk nudges, so every
-- template there is scoped by daysAway (recap = 0, at-risk >= 1). Once any
-- streak_update template is active, contexts with no eligible template are
-- skipped — these three together cover every case.

INSERT INTO notification_templates (name, type, title, body, eligibility_rules, image_url, active)
SELECT v.name, v.type, v.title, v.body, v.rules::jsonb, v.image_url, true
FROM (VALUES

-- ── streak_update ──────────────────────────────────────────────────────────
($$Streak - Sunday recap$$, 'streak_update',
 $${{#randomize}}{{streak}} days and counting{{or}}streak check: {{streak}} days 🔥{{or}}your week, {{username}}{{/randomize}}$$,
 $${{#if streak >= 30}}{{streak}} days. at this point it's not a streak, it's just who you are.{{else if streak >= 7}}{{streak}} days straight. most people quit by day 3, just saying.{{else}}{{streak}} days in. the first week is the hardest part and you're in it.{{/if}} new week, same energy.$$,
 '{"maxDaysAway": 0, "showProgress": true}',
 'notification-templates/2c799eb2-bf88-4f90-9fa4-af5ed2d98ff7.webp'),

($$Streak - at risk (grace)$$, 'streak_update',
 $${{#randomize}}your {{streak}}-day streak is waiting{{or}}quick one, {{username}}{{or}}still time today{{/randomize}}$$,
 $${{#randomize}}no pomodoro yet today. one session keeps your {{streak}}-day streak going.{{or}}your {{streak}}-day streak needs today's session. 25 minutes and you're done for the night.{{or}}the day's not over. one pomodoro and your {{streak}}-day streak keeps going.{{/randomize}}$$,
 '{"minDaysAway": 1, "requiresEarlyNudge": true, "showProgress": true}',
 'notification-templates/6a39e14a-218b-4569-9200-4c62b2fc4d31.webp'),

($$Streak - at risk (last grace day)$$, 'streak_update',
 $${{#randomize}}your streak ends at midnight{{or}}last chance, {{username}}{{or}}{{streak}} days, a few hours left{{/randomize}}$$,
 $${{#randomize}}you missed yesterday, so today's your last grace day. one pomodoro before midnight saves your {{streak}}-day streak.{{or}}{{streak}} days of work, gone at midnight. even a short session counts.{{or}}not saying drop everything. saying one short session tonight saves {{streak}} days.{{/randomize}}$$,
 '{"minDaysAway": 1, "requiresLastChance": true, "showProgress": true}',
 'notification-templates/1c4d82a7-12b3-406b-a37c-659e0e455d8b.webp'),

-- ── streak_milestone ───────────────────────────────────────────────────────
($$Milestone - first week$$, 'streak_milestone',
 $${{#if streak == 3}}3 days in a row 🔥{{else}}one full week 🔥{{/if}}$$,
 $${{#if streak == 3}}three days is where it starts turning into a habit. see you tomorrow for day 4.{{else}}7 days straight, {{username}}. that's a routine now. next stop: 14.{{/if}}$$,
 '{"maxStreak": 7, "showProgress": true}',
 'notification-templates/2c799eb2-bf88-4f90-9fa4-af5ed2d98ff7.webp'),

($$Milestone - big numbers$$, 'streak_milestone',
 $${{streak}}-day streak 🏆$$,
 $${{#if streak >= 100}}100 days. triple digits. genuinely rare — thanks for showing up every single day.{{else if streak >= 50}}50 days. you've focused more days in a row than most people do all year.{{else if streak >= 30}}a full month without missing a day. 50 is next.{{else}}two weeks straight. this is usually where it stops feeling like effort.{{/if}}$$,
 '{"minStreak": 14, "showProgress": true}',
 'notification-templates/a3595e96-6ee0-45ef-9f3a-c7159f22a24d.webp'),

-- ── daily_nudge (sent at the user's most common focus hour) ───────────────
($$Nudge - usual focus time$$, 'daily_nudge',
 $${{#randomize}}it's your usual focus time{{or}}this is usually when you lock in{{or}}ready when you are, {{username}}{{/randomize}}$$,
 $${{#randomize}}you normally start around now. do one pomodoro, then decide if you want another.{{or}}your brain's used to focusing at this hour. might as well use it.{{or}}one session. phone face down. that's the whole ask.{{/randomize}}$$,
 '{"showProgress": true}',
 'notification-templates/c50b6fd2-54ee-40c9-b274-eda45713c78f.webp'),

($$Nudge - keep the streak climbing$$, 'daily_nudge',
 $${{streak}} days and today's still open$$,
 $$no pomodoro yet today. start one now and your {{streak}}-day streak keeps climbing.$$,
 '{"minStreak": 2, "showProgress": true}',
 'notification-templates/2c799eb2-bf88-4f90-9fa4-af5ed2d98ff7.webp'),

-- ── comeback ───────────────────────────────────────────────────────────────
($$Comeback - few days$$, 'comeback',
 $${{#randomize}}hey, been a few days{{or}}your timer's getting dusty{{or}}still here, {{username}}{{/randomize}}$$,
 $${{#randomize}}{{daysAway}} days off is fine. today's a good day to restart.{{or}}no guilt trip. just one 25-minute session to get back in rhythm.{{or}}restarting is easier than it feels. one pomodoro, that's it.{{/randomize}}$$,
 '{"maxDaysAway": 6, "showProgress": true}',
 'notification-templates/ec5f1f29-f972-45c2-b632-5246849341a1.webp'),

($$Comeback - long gap$$, 'comeback',
 $${{#randomize}}it's been {{daysAway}} days{{or}}long time no focus{{/randomize}}$$,
 $${{#randomize}}life gets busy. when you're ready, start small — even a 15-minute session counts.{{or}}your stats are right where you left them. start with one short session and build from there.{{/randomize}}$$,
 '{"minDaysAway": 7, "showProgress": true}',
 'notification-templates/ec5f1f29-f972-45c2-b632-5246849341a1.webp'),

-- ── focus_complete (in-app, after the 1st/3rd/5th/8th session of the day) ─
($$Focus complete - session count$$, 'focus_complete',
 $${{#if sessionCount == 1}}first one done ✅{{else if sessionCount == 8}}8 sessions today?!{{else}}{{sessionCount}} sessions today{{/if}}$$,
 $${{#if sessionCount == 1}}the first one is always the hardest. enjoy the break.{{else if sessionCount == 3}}three down. take a longer break after the next one.{{else if sessionCount == 5}}5 pomodoros is a serious day. water, stretch, then decide.{{else}}that's a full workday of deep focus. it's ok to stop.{{/if}}$$,
 '{}',
 'notification-templates/2d1436fb-f37e-4b43-84ed-ea2e2e6eedbb.webp'),

-- ── daily_goal (in-app) ────────────────────────────────────────────────────
($$Daily goal - plain$$, 'daily_goal',
 $$daily goal done ✅$$,
 $${{#randomize}}{{minutes}} of {{goal}} minutes. anything else today is bonus.{{or}}{{goal}}-minute goal cleared. tomorrow's you says thanks.{{/randomize}}$$,
 '{}',
 'notification-templates/2c799eb2-bf88-4f90-9fa4-af5ed2d98ff7.webp'),

-- ── weekly_rank (Monday, rolling last 7 days) ──────────────────────────────
($$Weekly recap - minutes + rank$$, 'weekly_rank',
 $${{#if rank}}last 7 days: #{{rank}} worldwide{{else}}your last 7 days of focus{{/if}}$$,
 $${{weekSessions}} pomodoros, {{weekMinutes}} minutes. {{#if weekMinutes >= 600}}10+ hours of focus — seriously strong week.{{else if weekMinutes >= 300}}solid week. one extra session a day this week moves you up fast.{{else}}a start is a start. aim for one more session than last week.{{/if}}$$,
 '{"showLeaderboard": true}',
 'notification-templates/a3595e96-6ee0-45ef-9f3a-c7159f22a24d.webp'),

-- ── rank_passed (fires for BOTH people involved) ───────────────────────────
($$Rank passed - both directions$$, 'rank_passed',
 $${{#if direction == "you_passed"}}you just passed {{otherName}} 📈{{else}}{{otherName}} just passed you 👀{{/if}}$$,
 $${{#if direction == "you_passed"}}{{minutes}} minutes this week put you ahead. they'll probably want it back.{{else}}they're ahead on this week's board now. one pomodoro could flip it back.{{/if}}$$,
 '{"showLeaderboard": true}',
 'notification-templates/df3e211c-e4e8-4eca-9bab-55d246a70dda.webp'),

-- ── global_top ─────────────────────────────────────────────────────────────
($$Global top - defend the spot$$, 'global_top',
 $$#{{rank}} in the world this week 👑$$,
 $${{#if rank == 1}}you're first. everyone else is chasing you now.{{else}}top 5 globally. #{{rank}} isn't #1 though…{{/if}} the board resets every week.$$,
 '{"showLeaderboard": true}',
 'notification-templates/a3595e96-6ee0-45ef-9f3a-c7159f22a24d.webp'),

-- ── focus_insights (Wednesday 10am, last 4 weeks of sessions) ──────────────
($$Focus insights - go shorter$$, 'focus_insights',
 $${{#if windowIsClear}}you focus best {{bestWindow}}{{else}}your timer might be too long{{/if}}$$,
 $${{#if windowIsClear}}you finish {{bestWindowRate}}% of the pomodoros you start between {{bestWindow}}{{#if otherWindowRate}}, vs {{otherWindowRate}}% the rest of the day{{/if}}. {{/if}}your unfinished {{currentLength}}-minute sessions usually stop around minute {{quitMinute}}. try {{recommendedLength}}-minute pomodoros this week — finishing short sessions beats abandoning long ones.$$,
 '{"requiresLengthAdvice": "shorter"}',
 'notification-templates/c50b6fd2-54ee-40c9-b274-eda45713c78f.webp'),

($$Focus insights - go longer$$, 'focus_insights',
 $${{#if windowIsClear}}you focus best {{bestWindow}}{{else}}you're ready for longer sessions{{/if}}$$,
 $${{#if windowIsClear}}you finish {{bestWindowRate}}% of the pomodoros you start between {{bestWindow}} — protect that time. {{/if}}you're finishing almost every {{currentLength}}-minute session you start. that's a sign you can go deeper: try {{recommendedLength}} minutes this week.$$,
 '{"requiresLengthAdvice": "longer"}',
 'notification-templates/2c799eb2-bf88-4f90-9fa4-af5ed2d98ff7.webp'),

($$Focus insights - keep length$$, 'focus_insights',
 $${{#if windowIsClear}}you focus best {{bestWindow}}{{else}}your weekly focus report{{/if}}$$,
 $${{#if windowIsClear}}you finish {{bestWindowRate}}% of the pomodoros you start between {{bestWindow}}{{#if otherWindowRate}}, vs {{otherWindowRate}}% the rest of the day{{/if}}. try to schedule your hardest work there. {{/if}}based on your last {{sessionsAnalyzed}} sessions, your {{currentLength}}-minute timer is a fine fit — keep it for now.$$,
 '{"requiresLengthAdvice": "keep"}',
 'notification-templates/2d1436fb-f37e-4b43-84ed-ea2e2e6eedbb.webp')

) AS v(name, type, title, body, rules, image_url)
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates t WHERE t.name = v.name
);
