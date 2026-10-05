-- Fixes for misconfigured templates found in the 2026-10-05 review.
-- Reversible: only edits one condition and flips `active`; nothing is deleted.
-- Apply AFTER seed-notification-templates.sql (the replacements live there).
-- Apply: node scripts/apply-sql.js scripts/fix-notification-templates.sql

-- `minDaysAway` isn't in the comeback context, so the 7+ day branch never ran.
UPDATE notification_templates
   SET body = replace(body, 'minDaysAway &gt;= 7', 'daysAway &gt;= 7')
 WHERE name = 'Comeback - 7 day';

-- Filed under streak_milestone with requiresEarlyNudge: a milestone context has
-- no isLastChance, so hitting 7 days could say "your streak is about to die".
-- Replaced by "Streak - at risk (grace)".
UPDATE notification_templates SET active = false
 WHERE name = 'Streak at risk - evening' AND type = 'streak_milestone';

-- Filed under daily_nudge: congratulates people who haven't focused today.
-- Replaced by "Milestone - first week" / "Milestone - big numbers".
UPDATE notification_templates SET active = false
 WHERE name = 'Streak milestone - hit' AND type = 'daily_nudge';

-- rank_passed fires for both people; this said "X just passed you" to the
-- person who did the passing. Replaced by "Rank passed - both directions".
UPDATE notification_templates SET active = false
 WHERE name = 'Rank passed' AND type = 'rank_passed';

-- Unranked users get rank = '' → title "rank #" and `'' <= 5` is true, so they
-- were told "Top 5. You're basically famous now."
-- Replaced by "Weekly recap - minutes + rank".
UPDATE notification_templates SET active = false
 WHERE name = 'Weekly rank - Monday summary' AND type = 'weekly_rank';
