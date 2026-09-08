/** Same-origin JSON fetch. Throws the server's `error` string so views can just print it. */
async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    method,
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(detail?.error || `${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  del: <T>(path: string) => req<T>("DELETE", path),
  get: <T>(path: string) => req<T>("GET", path),
  patch: <T>(path: string, body?: unknown) => req<T>("PATCH", path, body),
  post: <T>(path: string, body?: unknown) => req<T>("POST", path, body),
};

/**
 * Direct-to-bucket PUT — not /api, no credentials, signature is in the query string.
 * XHR instead of fetch so `onProgress` can report bytes sent; fetch has no upload
 * progress event.
 */
export function uploadToBucket(url: string, body: Blob, onProgress?: (loaded: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    // Stored as object metadata and echoed on every read, so the browser keeps the photo
    // instead of refetching it each time the feed re-renders. Photo keys are immutable.
    xhr.setRequestHeader("Cache-Control", "public, max-age=31536000, immutable");
    xhr.setRequestHeader("Content-Type", body.type);
    if (onProgress) xhr.upload.addEventListener("progress", (e) => onProgress(e.loaded));
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Upload failed: ${xhr.status}`));
    });
    xhr.addEventListener("error", () => reject(new Error("Upload failed")));
    xhr.send(body);
  });
}
