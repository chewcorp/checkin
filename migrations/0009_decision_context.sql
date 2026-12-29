-- What Russell needs to answer a decision without looking anything up. New
-- decisions must have it (POST /api/decisions). It stays NULL on rows queued
-- before this migration, and those can't be sent as notifications.
ALTER TABLE decision ADD COLUMN context TEXT;
