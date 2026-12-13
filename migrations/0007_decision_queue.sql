-- CCP-586 decision queue. One row per short yes/no/pick decision.
-- options is a JSON array for pick decisions and NULL for yes/no.
-- answer and answered_at stay NULL until the decision is answered once.
CREATE TABLE IF NOT EXISTS decision (
    id            TEXT PRIMARY KEY,
    prompt        TEXT NOT NULL,
    asked_at      TEXT NOT NULL,
    context_link  TEXT,
    options       TEXT,
    blocks        TEXT NOT NULL CHECK (blocks IN ('inbox', 'friction', 'wap', 'review')),
    answer        TEXT,
    answered_at   TEXT,
    CHECK ((answer IS NULL) = (answered_at IS NULL))
);

CREATE INDEX IF NOT EXISTS decision_open_asked_at ON decision (asked_at) WHERE answered_at IS NULL;

-- No seed rows here: this repo is public. Real decisions are enqueued through
-- POST /api/decisions (the deploy seeds one from the DECISION_SEED_ID secret).
