-- CCP-1538 phone links. One row per notification sent for a decision; the
-- token opens and answers that decision only, without a login. Kept out of the
-- decision table because GET /api/decisions returns every column of it.
CREATE TABLE IF NOT EXISTS decision_link (
    token         TEXT PRIMARY KEY,
    decision_id   TEXT NOT NULL REFERENCES decision(id),
    expires_at    TEXT NOT NULL
);
