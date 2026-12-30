-- Google Photos only: the description openbean last gave each item, to tell which are out of
-- date. Null means the item already had one of its own, which is left alone.
CREATE TABLE google_descriptions (asset_id TEXT PRIMARY KEY, description TEXT);
