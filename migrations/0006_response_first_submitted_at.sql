-- First answer time for the burden median. submitted_at stays the latest
-- write, so recency and exports still move when the answer is changed.
-- Rows already stored keep their current submitted_at; an edit that happened
-- before this column existed cannot be split back into two times.
ALTER TABLE checkin_response ADD COLUMN first_submitted_at TEXT;
UPDATE checkin_response SET first_submitted_at = submitted_at WHERE first_submitted_at IS NULL;
