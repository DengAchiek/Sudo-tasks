CREATE TABLE IF NOT EXISTS community_reports (
  id TEXT PRIMARY KEY,
  location TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  occurred_at TEXT NOT NULL,
  incident_type TEXT NOT NULL,
  road_users_json TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending verification'
    CHECK (status IN ('Pending verification', 'Verified', 'Rejected')),
  created_at INTEGER NOT NULL,
  CHECK ((latitude IS NULL AND longitude IS NULL) OR (latitude IS NOT NULL AND longitude IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS community_reports_created_at_idx
  ON community_reports(created_at DESC);
