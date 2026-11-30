ALTER TABLE schools ADD COLUMN subscription_required BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE platform_plans (
 id UUID PRIMARY KEY, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
 price_minor BIGINT NOT NULL CHECK(price_minor BETWEEN 0 AND 999999999999),
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 interval_months INTEGER NOT NULL CHECK(interval_months IN (1,3,6,12)),
 active BOOLEAN NOT NULL DEFAULT true, version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE platform_subscriptions (
 school_id UUID PRIMARY KEY REFERENCES schools(id), plan_id UUID NOT NULL REFERENCES platform_plans(id),
 plan_version INTEGER NOT NULL, plan_name TEXT NOT NULL, price_minor BIGINT NOT NULL,
 currency TEXT NOT NULL, interval_months INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('trial','active','cancelled')),
 starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL,
 grace_days INTEGER NOT NULL CHECK(grace_days BETWEEN 0 AND 30),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(ends_at>starts_at)
);
