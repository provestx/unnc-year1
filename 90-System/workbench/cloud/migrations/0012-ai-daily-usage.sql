-- One authoritative question/money table; flat attempts, no model content.
CREATE TABLE ai_daily_usage (
 attempt_id TEXT PRIMARY KEY NOT NULL,
 day TEXT NOT NULL,
 principal_key TEXT NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose IN ('practice','upload')),
 request_hash TEXT NOT NULL,
 questions INTEGER NOT NULL CHECK(questions BETWEEN 0 AND 1000),
 reserved_cost_micros INTEGER NOT NULL CHECK(reserved_cost_micros>=0),
 charged_cost_micros INTEGER CHECK(charged_cost_micros BETWEEN 0 AND reserved_cost_micros),
 state TEXT NOT NULL CHECK(state IN ('prepared','reserved','sent','settled','unknown','not_sent','imported')),
 budget_binding TEXT,
 reserved_at TEXT,
 sent_at TEXT,
 settled_at TEXT,
 result_hash TEXT,
 CHECK(state!='settled' OR charged_cost_micros IS NOT NULL),
 CHECK(length(day)=10 AND length(request_hash)=64)
);
CREATE INDEX ai_daily_usage_day_subject ON ai_daily_usage(day,principal_key);
