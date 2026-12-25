/**
 * Decodes a picked photo once and returns everything the upload needs: its intrinsic
 * size, a 180px-wide thumbnail, and a file every browser can display.
 *
 * ponytail: the browser already ships an image decoder and a WebP encoder, so this is
 * a canvas draw instead of a WASM codec in the Worker or a Cloudflare Images bill.
 * It also puts the HEIC transcode on the only device that can read HEIC — the iPhone
 * that took the photo. Move it server-side if we ever need renditions on demand.
 */

export const THUMB_WIDTH = 180;
/**
 * The copy every surface in the app renders. The card is at most --content-width (580px)
 * across, so this covers it at 2–3x DPR with room to pinch in, at ~200KB instead of the
 * original's several MB — and ~13MB of decoded RGBA instead of ~48MB for a 12MP phone photo.
 * The original is kept, untouched, for archive and download.
 */
export const DISPLAY_WIDTH = 1600;
const THUMB_TYPE = "image/webp";
const DISPLAY_QUALITY = 0.8;

/** Formats every target browser can paint. Anything else is re-encoded to JPEG. */
const DISPLAYABLE = /^image\/(jpeg|png|webp|gif|avif)$/;

/** Fixed width, aspect preserved, never upscaled — a photo narrower than the target is its own thumb. */
export function thumbSize(width: number, height: number, target = THUMB_WIDTH) {
  if (width <= target) return { height, width };
  return { height: Math.max(1, Math.round((height / width) * target)), width: target };
}

export type Prepared = {
  /** The bytes to upload as the original — the picked file untouched, unless it needed transcoding. */
  file: File;
  /** null when the thumbnail could not be encoded; the feed then falls back to the original. */
  thumb: Blob | null;
  /** null when the photo is already at or under DISPLAY_WIDTH, or the encode failed. */
  display: Blob | null;
  width: number;
  height: number;
};

async function encode(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  type: string,
  quality: number,
) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No 2d canvas context");
  // A 12MP photo down to 1600px is a 2.5x reduction; the default box filter aliases at
  // that ratio badly enough to see on hair and brickwork.
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ quality, type });
  // convertToBlob falls back to PNG for a type it can't encode — silently, and a PNG
  // rendition is *bigger* than the JPEG it replaces. Take JPEG over that.
  if (blob.type === type || type === "image/jpeg") return blob;
  return canvas.convertToBlob({ quality, type: "image/jpeg" });
}

/**
 * Throws when the browser cannot decode the file at all — desktop Chrome handed a
 * .heic from the Files app, say. That is the right place to fail: the bytes would
 * have uploaded fine and then shown as a broken image to everyone.
 */
export async function prepare(file: File): Promise<Prepared> {
  const bitmap = await createImageBitmap(file);
  try {
    const { height, width } = bitmap;
    const t = thumbSize(width, height);

    // A photo already at or under the target is its own placeholder — re-encoding it
    // buys nothing and can cost more bytes than the original. A missing thumbnail costs
    // a placeholder, not the photo, so a failed encode is not fatal either.
    const thumb =
      width <= THUMB_WIDTH
        ? null
        : await encode(bitmap, t.width, t.height, THUMB_TYPE, 0.8).catch(() => null);

    // Same deal one size up: the copy the app actually renders. Null means "use the
    // original", which is what a photo already this small wants anyway.
    const d = thumbSize(width, height, DISPLAY_WIDTH);
    const display =
      width <= DISPLAY_WIDTH
        ? null
        : await encode(bitmap, d.width, d.height, THUMB_TYPE, DISPLAY_QUALITY).catch(() => null);

    const file2 = DISPLAYABLE.test(file.type)
      ? file
      : new File(
          [await encode(bitmap, width, height, "image/jpeg", 0.92)],
          `${file.name.replace(/\.[^.]+$/, "")}.jpg`,
          { type: "image/jpeg" },
        );

    return { display, file: file2, height, thumb, width };
  } finally {
    bitmap.close();
  }
}

/**
 * Same thing on a worker thread. Decoding a 12MP photo and encoding two renditions of it
 * is tens of milliseconds of canvas work per photo — on the main thread that's the picker
 * animation and the progress bar stuttering while a 20-photo post is prepared.
 * One worker for the app, messages queue behind each other; a browser that can't start it
 * falls back to doing the work here, which is exactly what it did before.
 */
type Waiting = {
  file: File;
  resolve: (p: Prepared | Promise<Prepared>) => void;
  reject: (e: Error) => void;
};
const pending = new Map<number, Waiting>();
let worker: Worker | null = null;
let nextId = 0;

function spawn() {
  const w = new Worker(new URL("./thumbnail.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = ({ data }: MessageEvent<{ id: number; result?: Prepared; error?: string }>) => {
    const waiting = pending.get(data.id);
    pending.delete(data.id);
    if (!waiting) return;
    if (data.result) waiting.resolve(data.result);
    else waiting.reject(new Error(data.error || "Could not read image"));
  };
  const failover = () => {
    worker = null;
    const waiting = [...pending.values()];
    pending.clear();
    for (const w2 of waiting) w2.resolve(prepare(w2.file));
  };
  w.onerror = failover;
  w.onmessageerror = failover;
  return w;
}

export function prepareInWorker(file: File): Promise<Prepared> {
  let w: Worker;
  try {
    w = worker ??= spawn();
  } catch {
    return prepare(file);
  }
  return new Promise<Prepared>((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { file, reject, resolve });
    w.postMessage({ file, id });
  });
}
