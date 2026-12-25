-- Family members. The account itself is an Immich user; this row is what makes that
-- user a member of openbean, and what every post, comment and like hangs off.
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  immich_user_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  has_private_feed_access INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Bound to one email: Immich has to know the address before its owner can sign in.
CREATE TABLE invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  redeemed_by INTEGER REFERENCES users(id),
  redeemed_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT,
  post_date TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  like_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX idx_posts_feed ON posts(is_private, post_date DESC, id DESC);

-- A photo or video that lives in Immich. Immich dedupes by content, so two posts can
-- share an asset_id.
CREATE TABLE post_media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('image', 'video')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  -- 0 until Immich has made the thumbnails; everything below is filled in with it.
  ready INTEGER NOT NULL DEFAULT 0,
  width INTEGER,
  height INTEGER,
  duration_ms INTEGER,
  -- Immich's base64 SHA-1 of the original. Nothing reads it day to day: it is how posts
  -- get relinked if Immich is ever rebuilt and hands out new asset ids.
  checksum TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (post_id, asset_id)
);
CREATE INDEX idx_media_asset ON post_media(asset_id);

-- Who can be tagged. Not users: the children a post is about have no account.
CREATE TABLE people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE post_people (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, person_id)
) WITHOUT ROWID;
CREATE INDEX idx_post_people_person ON post_people(person_id, post_id);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  like_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX idx_comments_post ON comments(post_id, id);

CREATE TABLE likes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  likeable_type TEXT NOT NULL,
  likeable_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, likeable_type, likeable_id)
);
