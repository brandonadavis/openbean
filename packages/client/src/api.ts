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
  put: <T>(path: string, body?: unknown) => req<T>("PUT", path, body),
};

/**
 * Sends one photo or video as the raw request body. XHR instead of fetch so `onProgress`
 * can report bytes sent; fetch has no upload progress event.
 */
export function uploadMedia(
  postId: number,
  file: File,
  order: number,
  onProgress: (loaded: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/posts/${postId}/media?order=${order}`);
    // Header values are Latin-1 only, and file names aren't.
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    xhr.setRequestHeader("X-Modified-At", String(file.lastModified));
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.responseType = "json";
    xhr.upload.addEventListener("progress", (e) => onProgress(e.loaded));
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(xhr.response?.error ?? `Upload failed (${xhr.status})`));
    });
    xhr.addEventListener("error", () => reject(new Error("The connection was lost")));
    xhr.send(file);
  });
}
