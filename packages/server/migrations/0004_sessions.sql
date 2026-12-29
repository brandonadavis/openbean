-- Every session carries the version it was issued under. Raising it ends them all.
ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0;

-- The key that signs sessions comes from the environment now, so that a copy of this file
-- isn't enough to make one.
DELETE FROM settings WHERE key = 'jwt_secret';
