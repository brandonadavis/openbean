/// <reference lib="webworker" />
import { prepare } from "./thumbnail.ts";

/** Files and Blobs are structured-cloneable, so nothing here needs a transfer list. */
self.onmessage = async ({ data }: MessageEvent<{ id: number; file: File }>) => {
  try {
    self.postMessage({ id: data.id, result: await prepare(data.file) });
  } catch (err) {
    self.postMessage({ error: (err as Error).message, id: data.id });
  }
};
