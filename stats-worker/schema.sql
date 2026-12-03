CREATE TABLE IF NOT EXISTS daily_stats (
  day TEXT PRIMARY KEY,
  unique_visitors INTEGER NOT NULL DEFAULT 0,
  new_visitors INTEGER NOT NULL DEFAULT 0,
  pageviews INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS seen_visitors (
  hash TEXT PRIMARY KEY,
  first_day TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_seen (
  day TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (day, hash)
);

CREATE INDEX IF NOT EXISTS idx_daily_seen_day ON daily_seen(day);
