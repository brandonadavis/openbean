type Uploaded = { id: number; sort_order: number };
type Local = { id: number | string; mediaId?: number; sort_order?: number };

/**
 * A draft's photos: those the server has, and those only this device does. The app can be
 * closed between a file arriving and hearing that it did, so a local file whose place is
 * already taken on the server is the same file.
 */
export function mergeItems<P extends Uploaded, L extends Local>(
  photos: P[],
  local: L[],
  removed: number[],
) {
  const taken = new Set(photos.map((photo) => photo.sort_order));
  const waiting = local.filter(
    (item) => !item.mediaId && !(item.sort_order !== undefined && taken.has(item.sort_order)),
  );
  const uploaded = photos
    .filter((photo) => !removed.includes(photo.id))
    .map((photo) => ({ ...photo, mediaId: photo.id }));
  const place = (item: { sort_order?: number }) => item.sort_order ?? Number.MAX_SAFE_INTEGER;
  return {
    dropped: local.filter((item) => !waiting.includes(item)),
    // Stable, so files with no place yet stay in the order they were picked.
    items: [...uploaded, ...waiting].sort((a, b) => place(a) - place(b)),
  };
}
