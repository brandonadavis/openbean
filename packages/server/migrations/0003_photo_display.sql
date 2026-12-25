-- 1600px-wide WebP copy uploaded alongside the original and the thumb. This is what
-- every app surface renders; the original is kept for archive and download only.
-- NULL means the client could not make one, or the photo was already narrower than
-- that — either way callers fall back to the original.
ALTER TABLE post_photos ADD COLUMN display_key TEXT;
