/**
 * What the editor shows for a picked photo. Never the file itself: an <img> pointed at a
 * 12MP original costs ~50MB of decoded bitmap to fill a phone screen, and twenty of them
 * is what makes iOS drop the tab. The file is uploaded untouched; Immich makes the
 * renditions everyone else sees.
 */
const PREVIEW_WIDTH = 1200;

/** Fixed width, aspect preserved, never upscaled. */
export function fit(width: number, height: number, target = PREVIEW_WIDTH) {
  if (width <= target) return { height, width };
  return { height: Math.max(1, Math.round((height / width) * target)), width: target };
}

export type Preview = { blob: Blob; width: number; height: number };

async function render(file: File): Promise<Preview> {
  const bitmap = await createImageBitmap(file);
  try {
    const { height, width } = fit(bitmap.width, bitmap.height);
    if (width === bitmap.width) return { blob: file, height, width };
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2d canvas context");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);
    return {
      blob: await canvas.convertToBlob({ quality: 0.8, type: "image/jpeg" }),
      height,
      width,
    };
  } finally {
    bitmap.close();
  }
}

/** One at a time: a decoded original is the very thing there must not be twenty of. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Rejects when this browser can't decode the file, such as a .heic outside Safari. Makes
 * nothing if the file is no longer `wanted` once its turn comes.
 */
export function preview(file: File, wanted: () => boolean): Promise<Preview | undefined> {
  const next = queue.then(() => (wanted() ? render(file) : undefined));
  queue = next.catch(() => {});
  return next;
}
