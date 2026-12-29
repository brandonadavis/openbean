-- Google Photos only: the title of the album each item was put in, to take it out again when
-- it's discarded. Items without a row are from when there was one album for everything.
CREATE TABLE google_albums (asset_id TEXT PRIMARY KEY, album TEXT NOT NULL);
