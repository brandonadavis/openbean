-- The id of the user in whichever backend signs them in: Immich's, or Google's `sub`.
ALTER TABLE users RENAME COLUMN immich_user_id TO external_id;

-- What openbean sets up for itself, so it doesn't have to be configured.
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Ids from one backend mean nothing to the other. Anything already here is from Immich.
INSERT INTO settings (key, value) SELECT 'backend', 'immich' WHERE EXISTS (SELECT 1 FROM users);

-- Immich only: assets openbean added, as opposed to ones the account already had. Only
-- these are trashed with their post.
CREATE TABLE uploaded (asset_id TEXT PRIMARY KEY);

-- Google Photos only: media no post uses, which its API can't delete.
CREATE TABLE discarded (asset_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
