CREATE TABLE IF NOT EXISTS login_limits (
 client_ip TEXT PRIMARY KEY NOT NULL,
 attempts TEXT NOT NULL,
 attempt_count INTEGER NOT NULL CHECK(attempt_count BETWEEN 1 AND 11),
 blocked_until INTEGER NOT NULL DEFAULT 0,
 updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_limits_updated ON login_limits(updated_at);
CREATE TABLE IF NOT EXISTS audit_events (
 event_id TEXT PRIMARY KEY NOT NULL,
 occurred_at INTEGER NOT NULL,
 event_type TEXT NOT NULL CHECK(event_type IN ('login_success','login_failure','login_invalid','login_rate_limited','logout')),
 client_ip TEXT NOT NULL CHECK(length(client_ip) BETWEEN 2 AND 45),
 country TEXT CHECK(country IS NULL OR length(country)=2),
 http_status INTEGER NOT NULL CHECK(http_status BETWEEN 100 AND 599)
);
CREATE INDEX IF NOT EXISTS audit_events_time ON audit_events(occurred_at);
CREATE VIEW IF NOT EXISTS recent_audit_events AS
 SELECT event_id,occurred_at,event_type,client_ip,country,http_status FROM audit_events
 WHERE occurred_at >= unixepoch()-2592000;
CREATE TABLE IF NOT EXISTS security_maintenance (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 last_cleanup INTEGER NOT NULL
);
