import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Where the photos live and who vouches for sign-ins. One per deployment: Immich or
 * Google Photos. Nothing outside this directory knows which.
 */
export interface Backend {
  name: "immich" | "google";
  /** Something to say in the log at startup. Throws if the backend can't be reached. */
  check(): Promise<string>;

  /** The URL to send the browser to. */
  startLogin(redirectUri: string, state: string, codeChallenge: string): Promise<string>;
  /** `callbackUrl` is openbean's, with the provider's query. May throw UnknownAccountError. */
  finishLogin(callbackUrl: string, state: string, codeVerifier: string): Promise<Identity>;
  /** Called before an invited address signs in. */
  invite(email: string, name: string): Promise<void>;
  /** What to store as a member's avatar_url; undefined leaves it as it is. */
  avatarUrl(identity: Identity, userId: number): Promise<string | null | undefined>;
  /** For backends whose pictures aren't public URLs, served as /api/users/:id/avatar. */
  avatar?(externalId: string): Promise<Response>;

  /** Stores a file. A file it already has, discarded or not, comes back usable. */
  upload(file: Upload): Promise<{ id: string }>;
  /** Null while the backend is still processing. */
  info(id: string): Promise<MediaInfo | null>;
  /** Set when the browser can send a file to the storage itself, sparing openbean the bytes. */
  direct?: {
    /** A one-off URL that takes this file's bytes and answers with a token. */
    start(file: { mime: string; size: number }, origin: string): Promise<string>;
    /** Stores what was sent there, as `upload` would. */
    finish(token: string, filename: string): Promise<{ id: string }>;
  };
  /** A rendition or video, unread. */
  fetch(
    id: string,
    kind: MediaKind,
    method: string,
    headers: Record<string, string>,
  ): Promise<Response>;
  /**
   * A file to keep on openbean's own disk, or null while the backend is still processing it.
   * Set when the backend stores media somewhere that could go away.
   */
  download?(id: string, variant: CopyVariant): Promise<Download | null>;
  /** No post uses these any more. Must be recoverable. */
  discard(ids: string[]): Promise<void>;

  /** Set when an admin has to authorise the storage account from the app. */
  library?: {
    /** The connected account's email, or null. */
    account(): Promise<string | null>;
    connectUrl(redirectUri: string, state: string, codeChallenge: string): Promise<string>;
    connect(callbackUrl: string, codeVerifier: string): Promise<void>;
  };
}

export type Identity = { id: string; email: string; name: string; picture?: string | null };
export type MediaKind = "preview" | "thumb" | "video";
/** Which version of a file: just the best there is, so far. */
export type CopyVariant = "original";
/** `takenAt` is an ISO date, when the backend knows it. */
export type Download = { response: Response; takenAt?: string };
export type MediaInfo = {
  width: number;
  height: number;
  duration_ms: number | null;
  /** Of the original, where the backend says: how posts could be relinked after a rebuild. */
  checksum: string | null;
};
export type Upload = {
  body: ReadableStream<Uint8Array>;
  /** Carries the extension that matches `mime`. */
  filename: string;
  mime: string;
  /** From Content-Length, when the client sent one. */
  size?: number;
  modifiedAt: string;
  maxBytes: number;
};

/** The backend answered, and the answer was no. A 400's message is shown to the user. */
export class BackendError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
/** Sign-in by someone the backend has no account for. */
export class UnknownAccountError extends Error {}
/** The upload outgrew its limit partway through. */
export class TooLargeError extends Error {}

export function errorFrom(status: number, body: string) {
  let message = `Backend responded ${status}`;
  try {
    const parsed = JSON.parse(body) as { message?: unknown; error?: { message?: unknown } };
    const said = parsed.message ?? parsed.error?.message;
    if (typeof said === "string") message = said;
  } catch {
    // not JSON — the status is all there is to say
  }
  return new BackendError(status, message);
}

export async function* capped(file: Upload) {
  let bytes = 0;
  for await (const chunk of file.body) {
    bytes += chunk.length;
    // Throwing here destroys the outgoing request, so the partial file is dropped.
    if (bytes > file.maxBytes) throw new TooLargeError();
    yield chunk;
  }
}

/**
 * POSTs a streamed body without ever holding it in memory, and returns the response text.
 * node:http rather than fetch, whose 5-minute timeouts would cut off a long video.
 */
export async function postStream(
  url: string,
  headers: Record<string, string | number>,
  body: AsyncIterable<Uint8Array>,
) {
  const target = new URL(url);
  const request = target.protocol === "https:" ? httpsRequest : httpRequest;
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(target, { headers, method: "POST" }, resolve);
    // Covers both ends: a phone that drops off kills the outgoing request, and a backend
    // that hangs up stops the read from the phone. Rejecting after it has already answered
    // is a no-op, and its answer is the more useful of the two.
    pipeline(Readable.from(body), req).catch(reject);
  });
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  const status = res.statusCode ?? 0;
  if (status < 200 || status >= 300) throw errorFrom(status, text);
  return text;
}
