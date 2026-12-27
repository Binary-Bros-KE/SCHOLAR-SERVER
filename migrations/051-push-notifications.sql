-- Web push: every browser or installed app where a person turned notifications on.
-- The endpoint is the push service address for that device; p256dh and auth are its encryption keys.
CREATE TABLE push_subscriptions (
 school_id UUID NOT NULL REFERENCES schools(id),
 user_id UUID NOT NULL REFERENCES users(id),
 endpoint TEXT NOT NULL CHECK(length(endpoint) BETWEEN 1 AND 1000),
 p256dh TEXT NOT NULL CHECK(length(p256dh) BETWEEN 1 AND 200),
 auth TEXT NOT NULL CHECK(length(auth) BETWEEN 1 AND 100),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id, endpoint)
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(school_id, user_id);
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON push_subscriptions TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
-- In-app notifications are also pushed once their transaction commits: a background sender picks up
-- rows not pushed yet. Notifications from before this change are history and are not pushed.
ALTER TABLE notifications ADD COLUMN pushed_at TIMESTAMPTZ;
UPDATE notifications SET pushed_at=created_at;
CREATE INDEX notifications_unpushed ON notifications(created_at) WHERE pushed_at IS NULL;
