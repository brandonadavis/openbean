import { randomUUID } from "node:crypto";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Every call openbean makes to Immich, and the only file that knows its API. Written
 * against v4.0.1, using only endpoints its OpenAPI spec marks Stable.
 */

/** Immich answered, and the answer was no. `status` is Immich's. */
export class ImmichError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The upload outgrew its limit partway through. */
export class TooLargeError extends Error {}

export type ImmichConfig = { url: string; familyKey: string; adminKey: string };
export type Immich = ReturnType<typeof immich>;

export type LoginResult = { accessToken: string; userId: string; userEmail: string; name: string };

type Asset = {
  thumbhash: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  checksum: string;
};

export type Upload = {
  body: ReadableStream<Uint8Array>;
  /** Its extension is what Immich decides the file type from — the content type is ignored. */
  filename: string;
  modifiedAt: string;
  maxBytes: number;
};

const CALL_TIMEOUT = 15_000;
/** A page of posts waits on this, so a struggling Immich must not hold the feed up. */
const STATUS_TIMEOUT = 2_000;

const MEDIA_PATHS = {
  preview: "thumbnail?size=preview",
  thumb: "thumbnail?size=thumbnail",
  video: "video/playback",
} as const;
export type MediaKind = keyof typeof MEDIA_PATHS;

async function errorFrom(status: number, body: string) {
  let message = `Immich responded ${status}`;
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed.message === "string") message = parsed.message;
  } catch {
    // not JSON — the status is all there is to say
  }
  return new ImmichError(status, message);
}

/**
 * The multipart body, streamed. Fields go first because Immich reads `filename` while the
 * file part is still arriving, and rejects the upload if it hasn't seen it by then.
 */
async function* multipart(boundary: string, fields: Record<string, string>, file: Upload) {
  for (const [name, value] of Object.entries(fields)) {
    yield Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    );
  }
  yield Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="assetData"; filename="upload"\r\n` +
      "Content-Type: application/octet-stream\r\n\r\n",
  );
  let bytes = 0;
  for await (const chunk of file.body) {
    bytes += chunk.length;
    // Throwing here destroys the request to Immich, which drops the partial file.
    if (bytes > file.maxBytes) throw new TooLargeError();
    yield chunk;
  }
  yield Buffer.from(`\r\n--${boundary}--\r\n`);
}

async function readAll(stream: Readable) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export function immich({ url, familyKey, adminKey }: ImmichConfig) {
  const base = `${url.replace(/\/+$/, "")}/api`;
  const family = { "x-api-key": familyKey };
  const admin = { "x-api-key": adminKey };

  async function call<T>(
    method: string,
    path: string,
    opts: { headers?: Record<string, string>; body?: unknown; timeout?: number } = {},
  ): Promise<T> {
    const res = await fetch(base + path, {
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      headers: {
        ...opts.headers,
        ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      method,
      signal: AbortSignal.timeout(opts.timeout ?? CALL_TIMEOUT),
    });
    const body = await res.text();
    if (!res.ok) throw await errorFrom(res.status, body);
    return (body ? JSON.parse(body) : undefined) as T;
  }

  return {
    asset: (id: string) =>
      call<Asset>("GET", `/assets/${id}`, { headers: family, timeout: STATUS_TIMEOUT }),

    /** Creates the account an invited address will sign in to, unless it already has one. */
    async ensureUser(email: string, name: string) {
      const users = await call<{ email: string }[]>("GET", "/admin/users", { headers: admin });
      if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) return;
      // No password: Immich allows that while OAuth is on, and links the account to the
      // Google identity with this email the first time it signs in.
      await call("POST", "/admin/users", { body: { email, name }, headers: admin });
    },

    /** Trades Google's redirect for an Immich user. `url` is openbean's full callback URL. */
    finishLogin: (url: string, state: string, codeVerifier: string) =>
      call<LoginResult>("POST", "/oauth/callback", {
        body: { codeVerifier, state, url },
        timeout: 30_000,
      }),

    logout: (accessToken: string) =>
      call("POST", "/auth/logout", { headers: { Authorization: `Bearer ${accessToken}` } }),

    /**
     * A rendition or video, unread. `identity` because fetch would otherwise decompress
     * the body and leave a Content-Length and ranges that no longer describe it.
     */
    media: (id: string, kind: MediaKind, method: string, headers: Record<string, string>) =>
      fetch(`${base}/assets/${id}/${MEDIA_PATHS[kind]}`, {
        headers: { ...headers, ...family, "Accept-Encoding": "identity" },
        method,
      }),

    profileImage: (userId: string) =>
      fetch(`${base}/users/${userId}/profile-image`, {
        headers: family,
        signal: AbortSignal.timeout(CALL_TIMEOUT),
      }),

    /** Undoes `trash`. A no-op for assets that aren't in it. */
    restore: (ids: string[]) =>
      call("POST", "/trash/restore/assets", { body: { ids }, headers: family }),

    startLogin: (redirectUri: string, state: string, codeChallenge: string) =>
      call<{ url: string }>("POST", "/oauth/authorize", {
        body: { codeChallenge, redirectUri, state },
      }),

    /** To Immich's trash, where it stays recoverable — `force` would delete the file. */
    trash: (ids: string[]) =>
      call("DELETE", "/assets", { body: { force: false, ids }, headers: family }),

    /**
     * Streams a file into the family library without ever holding it in memory. node:http
     * rather than fetch, whose built-in 5-minute timeouts would cut off a long video.
     */
    async upload(file: Upload): Promise<{ id: string; status: "created" | "duplicate" }> {
      const boundary = `openbean-${randomUUID()}`;
      const target = new URL(`${base}/assets`);
      const request = target.protocol === "https:" ? httpsRequest : httpRequest;
      const res = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = request(
          target,
          {
            headers: { ...family, "Content-Type": `multipart/form-data; boundary=${boundary}` },
            method: "POST",
          },
          resolve,
        );
        const fields = {
          fileCreatedAt: file.modifiedAt,
          fileModifiedAt: file.modifiedAt,
          filename: file.filename,
        };
        // Covers both ends: a phone that drops off kills the request to Immich, and an
        // Immich that hangs up stops the read from the phone. Rejecting after Immich has
        // already answered is a no-op, and its answer is the more useful of the two.
        pipeline(Readable.from(multipart(boundary, fields, file)), req).catch(reject);
      });
      const body = await readAll(res);
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 300) throw await errorFrom(status, body);
      return JSON.parse(body);
    },

    version: () =>
      call<{ major: number; minor: number; patch: number }>("GET", "/server/version", {
        timeout: STATUS_TIMEOUT,
      }),
  };
}
