-- Streak at-risk emails now go out at a random evening time (send-slots.ts),
-- one per evening: grace day 1 → "still time today", last grace day →
-- "ends at midnight". Rewrites the two rows from seed-notification-templates.sql
-- whose copy assumed fixed 9pm/11pm sends.
-- Apply: node scripts/apply-sql.js scripts/update-streak-templates.sql

UPDATE notification_templates SET
  title = $${{#randomize}}your {{streak}}-day streak is waiting{{or}}quick one, {{username}}{{or}}still time today{{/randomize}}$$,
  body  = $${{#randomize}}no pomodoro yet today. one session keeps your {{streak}}-day streak going.{{or}}your {{streak}}-day streak needs today's session. 25 minutes and you're done for the night.{{or}}the day's not over. one pomodoro and your {{streak}}-day streak keeps going.{{/randomize}}$$
WHERE name = 'Streak - at risk (grace)';

UPDATE notification_templates SET
  name  = 'Streak - at risk (last grace day)',
  title = $${{#randomize}}your streak ends at midnight{{or}}last chance, {{username}}{{or}}{{streak}} days, a few hours left{{/randomize}}$$,
  body  = $${{#randomize}}you missed yesterday, so today's your last grace day. one pomodoro before midnight saves your {{streak}}-day streak.{{or}}{{streak}} days of work, gone at midnight. even a short session counts.{{or}}not saying drop everything. saying one short session tonight saves {{streak}} days.{{/randomize}}$$
WHERE name = 'Streak - at risk (11pm last call)';
