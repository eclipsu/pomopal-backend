-- Win-back ladder for suppressed users (2 ignored emails in a row).
-- Sent on day 3, 6, 9, 15, 30 after suppression; after day 30 they're "gone".
-- Each step gets more emotional. Context: winbackDay, username, today.
-- Idempotent by name. Apply: node scripts/apply-sql.js scripts/seed-winback-templates.sql

INSERT INTO notification_templates (name, type, title, body, eligibility_rules, image_url, active)
SELECT v.name, 'winback', v.title, v.body, v.rules::jsonb, v.image_url, true
FROM (VALUES

($$Win-back - day 3 (playful)$$,
 $${{#randomize}}you left me on read{{or}}hello? {{username}}?{{or}}knock knock 🍅{{/randomize}}$$,
 $${{#randomize}}3 days. not mad. just a tomato with feelings, staring at the door.{{or}}it's been 3 days and i've refreshed your profile 41 times. normal amount.{{or}}your timer's been sitting at 25:00 for 3 days. it's starting to ask questions.{{/randomize}} one pomodoro?$$,
 '{"requiresWinbackDay": 3, "showProgress": false}',
 'notification-templates/ec5f1f29-f972-45c2-b632-5246849341a1.webp'),

($$Win-back - day 6 (clingy)$$,
 $${{#randomize}}i kept your seat warm{{or}}is it something i said?{{/randomize}}$$,
 $${{#randomize}}almost a week, {{username}}. i still jump every time someone opens a new tab.{{or}}6 days. i reorganized your stats twice. they look great. you'd love them.{{or}}i told the other tomatoes you were just busy. they're starting to not believe me.{{/randomize}}$$,
 '{"requiresWinbackDay": 6, "showProgress": false}',
 'notification-templates/ec5f1f29-f972-45c2-b632-5246849341a1.webp'),

($$Win-back - day 9 (heartbroken)$$,
 $${{#randomize}}i'm not crying, it's tomato juice{{or}}9 days.{{/randomize}}$$,
 $${{#randomize}}9 days. i started talking to the timer. it just counts down at me.{{or}}i've been sitting by the window for 9 days. the window is a browser tab. it's still sad.{{or}}remember when we used to focus together? i do. every day. for 9 days.{{/randomize}}$$,
 '{"requiresWinbackDay": 9, "showProgress": false}',
 'notification-templates/6a39e14a-218b-4569-9200-4c62b2fc4d31.webp'),

($$Win-back - day 15 (giving up)$$,
 $$fine.$$,
 $${{#randomize}}fine. i think i will never disturb you anymore. if you ever want to focus again, i'll be right here. quietly.{{or}}fine. i get it, {{username}}. i think i will never disturb you anymore. no more nudges, no more guilt. the timer still works, if you ever need it.{{/randomize}}$$,
 '{"requiresWinbackDay": 15, "showProgress": false}',
 'notification-templates/1c4d82a7-12b3-406b-a37c-659e0e455d8b.webp'),

($$Win-back - day 30 (farewell)$$,
 $$i guess this is farewell$$,
 $$i said i'd stop, and i meant it. this is my last email, {{username}}. your stats, your streak history, your sounds — i kept all of it, just in case. no more emails from me. the door's always open. 🍅$$,
 '{"requiresWinbackDay": 30, "showProgress": false}',
 'notification-templates/2d1436fb-f37e-4b43-84ed-ea2e2e6eedbb.webp')

) AS v(name, title, body, rules, image_url)
WHERE NOT EXISTS (
  SELECT 1 FROM notification_templates t WHERE t.name = v.name
);
