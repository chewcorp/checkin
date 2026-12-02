-- First answer time for the burden median. submitted_at stays the latest
-- write, so recency and exports still move when the answer is changed.
-- Rows already stored keep their current submitted_at; an edit that happened
-- before this column existed cannot be split back into two times.
ALTER TABLE checkin_response ADD COLUMN first_submitted_at TEXT;
UPDATE checkin_response SET first_submitted_at = submitted_at WHERE first_submitted_at IS NULL;

-- The old Worker stays live until the deploy that follows this migration.
-- Its inserts omit the new column. Fill the first answer time immediately,
-- so a later edit does not replace the only recorded timestamp.
CREATE TRIGGER checkin_response_set_first_submitted_at
AFTER INSERT ON checkin_response
FOR EACH ROW
WHEN NEW.first_submitted_at IS NULL
BEGIN
  UPDATE checkin_response
  SET first_submitted_at = NEW.submitted_at
  WHERE id = NEW.id;
END;
