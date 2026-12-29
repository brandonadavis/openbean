import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Where the photos live and who vouches for sign-ins. Nothing outside this directory knows
 * that it's Google Photos.
 */
export interface Backend {
  /** Something to say in the log at startup. Throws if the backend can't be reached. */
  check(): Promise<string>;

  /** The URL to send the browser to. */
  startLogin(redirectUri: string, state: string, codeChallenge: string): Promise<string>;
  /** `callbackUrl` is openbean's, with the provider's query. */
  finishLogin(callbackUrl: string, codeVerifier: string): Promise<Identity>;

  /** Stores a file. A file it already has, discarded or not, comes back usable. */
  upload(file: Upload): Promise<{ id: string }>;
  /** Null while the backend is still processing. */
  info(id: string): Promise<MediaInfo | null>;
  /** For the browser to send a file to the storage itself, sparing openbean the bytes. */
  direct: {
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
  /** No post uses these any more. Must be recoverable. */
  discard(ids: string[]): Promise<void>;

  /** The storage account, which an admin authorises from the app. */
  library: {
    /** The connected account's email, or null. */
    account(): Promise<string | null>;
    connectUrl(redirectUri: string, state: string, codeChallenge: string): Promise<string>;
    connect(callbackUrl: string, codeVerifier: string): Promise<void>;
  };
}

export type Identity = { id: string; email: string; name: string; picture: string | null };
export type MediaKind = "preview" | "thumb" | "video";
export type MediaInfo = { width: number; height: number };
export type Upload = {
  body: ReadableStream<Uint8Array>;
  /** Carries the extension that matches `mime`. */
  filename: string;
  mime: string;
  /** From Content-Length, when the client sent one. */
  size?: number;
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
