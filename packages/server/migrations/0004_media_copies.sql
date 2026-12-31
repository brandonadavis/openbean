-- Copies on openbean's own disk of media held by a backend that isn't. One row per version
-- of an asset; 'original' is the best the backend will hand over.
CREATE TABLE media_copies (
  asset_id TEXT NOT NULL,
  variant TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('image', 'video')),
  -- Relative to MEDIA_DIR. Null until the file is saved, as are the next four.
  path TEXT,
  mime TEXT,
  bytes INTEGER,
  sha256 TEXT,
  saved_at TEXT,
  -- Failures so far, and when to try again.
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error TEXT,
  -- When no post used it any more. The file stays where it is.
  trashed_at TEXT,
  PRIMARY KEY (asset_id, variant)
) WITHOUT ROWID;
