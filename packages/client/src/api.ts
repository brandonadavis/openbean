/** The server answered, and said no. Anything else thrown means it couldn't be reached. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Same-origin JSON fetch. Throws the server's `error` string so views can just print it. */
async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    method,
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(detail?.error || `${res.status} ${res.statusText}`, res.status);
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

/** XHR instead of fetch for `onProgress`: fetch has no upload progress event. */
function send(
  url: string,
  headers: Record<string, string>,
  file: File,
  onProgress: (loaded: number) => void,
) {
  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.addEventListener("progress", (e) => onProgress(e.loaded));
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.responseText);
      let error = "";
      try {
        error = JSON.parse(xhr.responseText).error;
      } catch {
        // not JSON — the status is all there is to say
      }
      reject(new Error(error || `Upload failed (${xhr.status})`));
    });
    xhr.addEventListener("error", () => reject(new Error("The connection was lost")));
    xhr.send(file);
  });
}

/**
 * Sends one photo or video: straight to the storage where the backend allows it, otherwise
 * (or if that fails) through openbean as the raw request body. Returns its media id.
 */
export async function uploadMedia(
  postId: number,
  file: File,
  order: number,
  onProgress: (loaded: number) => void,
) {
  const meta = { name: file.name, type: file.type };
  const { url } = await api.post<{ url: string | null }>(`/posts/${postId}/media/direct`, {
    ...meta,
    size: file.size,
  });
  if (url) {
    const headers = { "X-Goog-Upload-Command": "upload, finalize", "X-Goog-Upload-Offset": "0" };
    const token = await send(url, headers, file, onProgress).catch((err) => {
      console.warn("Direct upload failed, sending through openbean:", err.message);
    });
    if (token) {
      const stored = await api.post<{ id: number }>(`/posts/${postId}/media/direct/finish`, {
        ...meta,
        order,
        token,
      });
      return stored.id;
    }
  }
  const stored = await send(
    `/api/posts/${postId}/media?order=${order}`,
    {
      "Content-Type": file.type || "application/octet-stream",
      // Header values are Latin-1 only, and file names aren't.
      "X-Filename": encodeURIComponent(file.name),
      "X-Modified-At": String(file.lastModified),
    },
    file,
    onProgress,
  );
  return (JSON.parse(stored) as { id: number }).id;
}
