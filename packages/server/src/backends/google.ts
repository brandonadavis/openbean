import { decodeJwt } from "jose";
import type { Db } from "../db.ts";
import {
  type Backend,
  BackendError,
  capped,
  errorFrom,
  type Identity,
  postStream,
} from "./backend.ts";

/**
 * Google Photos as the library and Google as the sign-in. The Library API only lets an app
 * see what it uploaded, and cannot delete anything: what no post uses is collected in an
 * album for a person to clear out.
 */

const SCOPE = "https://www.googleapis.com/auth/photoslibrary.";
const SCOPES = ["appendonly", "readonly.appcreateddata", "edit.appcreateddata"].map(
  (s) => SCOPE + s,
);
/** Google keeps a baseUrl alive for 60 minutes. */
const URL_TTL = 50 * 60_000;
const CALL_TIMEOUT = 15_000;
const STATUS_TIMEOUT = 2_000;
/** Google wants fewer than 1000 characters. */
const DESCRIPTION_MAX = 999;
/** Descriptions brought up to date in one go, to leave most of the day's quota alone. */
const SYNC_MAX = 1000;
const SIZES = { preview: "=w1440-h1440", thumb: "=w360-h360" } as const;

const GOOGLE = {
  api: "https://photoslibrary.googleapis.com/v1",
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
};

export type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  db: Db;
  /** Uploads go in "<name> <year taken>", and "<name> – deleted" collects what no post uses. */
  albumName?: string;
  /** For tests. */
  endpoints?: typeof GOOGLE;
};

type Item = {
  baseUrl?: string;
  description?: string;
  mediaMetadata: {
    /** When it was taken, as Google Photos shows it. */
    creationTime?: string;
    width?: string;
    height?: string;
    video?: { status?: string };
  };
};
type Tokens = {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
};

/** The text of an item's posts, cut to what Google takes. */
function describe(bodies: Set<string>) {
  const text = [...bodies].join("\n\n");
  if (text.length <= DESCRIPTION_MAX) return text;
  // Not through the middle of an emoji.
  return `${text.slice(0, DESCRIPTION_MAX - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

export function google(config: GoogleConfig): Backend {
  const { clientId, clientSecret, db, albumName = "openbean", endpoints = GOOGLE } = config;
  const deletedAlbum = `${albumName} – deleted`;
  const urls = new Map<string, { url: string; expires: number }>();
  let access: { token: string; expires: number } | null = null;
  let warnedNoRanges = false;

  const get = async (key: string) =>
    (await db.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", key))?.value;
  const set = (key: string, value: string) =>
    db.run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", key, value);

  async function tokens(params: Record<string, string>) {
    const res = await fetch(endpoints.token, {
      body: new URLSearchParams({
        ...params,
        client_id: clientId,
        client_secret: clientSecret,
      }),
      method: "POST",
      signal: AbortSignal.timeout(CALL_TIMEOUT),
    });
    const body = await res.text();
    if (!res.ok) throw new BackendError(res.status, `Google token request failed: ${body}`);
    return JSON.parse(body) as Tokens;
  }

  /** The library account's access token, refreshed as needed. */
  async function accessToken() {
    if (access && access.expires > Date.now()) return access.token;
    const refresh = await get("google_refresh_token");
    if (!refresh) {
      throw new BackendError(
        400,
        "Google Photos isn't connected. An admin can connect it in Settings.",
      );
    }
    const t = await tokens({ grant_type: "refresh_token", refresh_token: refresh });
    access = { expires: Date.now() + (t.expires_in - 60) * 1000, token: t.access_token };
    return access.token;
  }

  async function api<T>(
    path: string,
    body?: unknown,
    timeout = CALL_TIMEOUT,
    method = body === undefined ? "GET" : "POST",
  ): Promise<T> {
    const res = await fetch(endpoints.api + path, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        "Content-Type": "application/json",
      },
      method,
      signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    if (!res.ok) throw errorFrom(res.status, text);
    return JSON.parse(text || "{}") as T;
  }

  /** Google asks for writes to one account to be made one at a time. */
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  }

  /** One this app made earlier, as it can see no others. */
  async function findAlbum(title: string) {
    let pageToken = "";
    do {
      const page = await api<{
        albums?: { id: string; title?: string }[];
        nextPageToken?: string;
      }>(`/albums?${new URLSearchParams({ pageSize: "50", pageToken })}`);
      const found = page.albums?.find((a) => a.title === title);
      if (found) return found.id;
      pageToken = page.nextPageToken ?? "";
    } while (pageToken);
  }

  async function album(title: string, fresh: boolean) {
    const key = `google_album:${title}`;
    const known = fresh ? undefined : await get(key);
    if (known) return known;
    const id =
      (await findAlbum(title)) ?? (await api<{ id: string }>("/albums", { album: { title } })).id;
    await set(key, id);
    return id;
  }

  /** Call inside `serial`, or two calls could each make the album. */
  async function addToAlbum(title: string, ids: string[]) {
    const body = { mediaItemIds: ids };
    try {
      await api(`/albums/${await album(title, false)}:batchAddMediaItems`, body);
    } catch (err) {
      // The album was deleted in Google Photos: make another.
      if (!(err instanceof BackendError) || (err.status !== 400 && err.status !== 404)) throw err;
      await api(`/albums/${await album(title, true)}:batchAddMediaItems`, body);
    }
  }

  /** Photos that aren't in the album count as removed. Call inside `serial`. */
  async function removeFromAlbum(title: string, ids: string[]) {
    try {
      await api(`/albums/${await album(title, false)}:batchRemoveMediaItems`, {
        mediaItemIds: ids,
      });
    } catch (err) {
      if (!(err instanceof BackendError) || (err.status !== 400 && err.status !== 404)) throw err;
      if (err.status === 400 && ids.length > 1) {
        // Google removes all or none, so one that isn't there holds up the rest.
        for (const id of ids) await removeFromAlbum(title, [id]);
      } else {
        console.warn(`${ids} not in "${title}":`, err.message);
      }
    }
  }

  // ponytail: one lookup per item not seen in 50 minutes. mediaItems:batchGet takes 50 at
  // a time, if the 10,000 requests/day quota ever gets close.
  async function item(id: string, timeout?: number) {
    const found = await api<Item>(`/mediaItems/${id}`, undefined, timeout);
    if (found.baseUrl) urls.set(id, { expires: Date.now() + URL_TTL, url: found.baseUrl });
    return found;
  }

  async function baseUrl(id: string) {
    const cached = urls.get(id);
    if (cached && cached.expires > Date.now()) return cached.url;
    const { baseUrl } = await item(id);
    if (!baseUrl) throw new BackendError(503, "Still processing");
    return baseUrl;
  }

  /** The album for the year an item was taken, or this year if Google doesn't say. */
  async function yearAlbum(id: string, created?: string) {
    const taken = created ?? (await item(id).catch(() => null))?.mediaMetadata.creationTime;
    const year = /^\d{4}/.exec(taken ?? "")?.[0] ?? new Date().getUTCFullYear();
    return `${albumName} ${year}`;
  }

  /** The items by the album each was put in. */
  async function byAlbum(ids: string[]) {
    const albums = new Map<string, string[]>();
    for (const id of ids) {
      const row = await db.first<{ album: string }>(
        "SELECT album FROM google_albums WHERE asset_id = ?",
        id,
      );
      const title = row?.album ?? albumName;
      albums.set(title, [...(albums.get(title) ?? []), id]);
    }
    return albums;
  }

  /** Turns uploaded bytes into a photo in the library. */
  function create(uploadToken: string, filename: string) {
    return serial(async () => {
      const { newMediaItemResults } = await api<{
        newMediaItemResults: {
          status?: { code?: number; message?: string };
          mediaItem?: { id: string; mediaMetadata?: Item["mediaMetadata"] };
        }[];
      }>("/mediaItems:batchCreate", {
        newMediaItems: [{ simpleMediaItem: { fileName: filename, uploadToken } }],
      });
      const [result] = newMediaItemResults;
      const id = result?.mediaItem?.id;
      if (!id) throw new BackendError(400, result?.status?.message ?? "Google refused the file");

      // Identical bytes get the same id back, which may be one a deleted post left behind.
      if (await db.first("SELECT 1 FROM discarded WHERE asset_id = ?", id)) {
        // Failing here must fail the upload, or the next clear-out would take a photo
        // that's in a post.
        await removeFromAlbum(deletedAlbum, [id]);
        await db.run("DELETE FROM discarded WHERE asset_id = ?", id);
      }
      // Whatever description it has came in the file, so a post's text may replace it.
      await db.run(
        "INSERT OR IGNORE INTO google_descriptions (asset_id, description) VALUES (?, '')",
        id,
      );
      // The photo is stored either way, so don't fail the post over its album.
      const title = await yearAlbum(id, result.mediaItem?.mediaMetadata?.creationTime);
      await db.run(
        "INSERT OR REPLACE INTO google_albums (asset_id, album) VALUES (?, ?)",
        id,
        title,
      );
      await addToAlbum(title, [id]).catch((err) =>
        console.warn(`Could not add ${id} to "${title}":`, err.message),
      );
      return { id };
    });
  }

  /** Items whose description isn't their posts' text, newest post first. */
  async function outdated() {
    const rows = await db.all<{ asset_id: string; body: string | null }>(
      `SELECT m.asset_id, p.body FROM post_media m JOIN posts p ON p.id = m.post_id
       WHERE p.published_at IS NOT NULL ORDER BY p.id`,
    );
    const bodies = new Map<string, Set<string>>();
    for (const { asset_id, body } of rows) {
      const texts = bodies.get(asset_id) ?? new Set();
      if (body) texts.add(body);
      // Moved to the end, so the order is that of each item's latest post.
      bodies.delete(asset_id);
      bodies.set(asset_id, texts);
    }
    const written = new Map(
      (
        await db.all<{ asset_id: string; description: string | null }>(
          "SELECT asset_id, description FROM google_descriptions",
        )
      ).map((r) => [r.asset_id, r.description]),
    );
    return [...bodies]
      .reverse()
      .map(([id, texts]) => ({ id, isNew: !written.has(id), text: describe(texts) }))
      .filter(({ id, text }) => written.get(id) !== null && (written.get(id) ?? "") !== text)
      .slice(0, SYNC_MAX);
  }

  async function writeDescription(id: string, text: string, isNew: boolean) {
    // Outside the try: not being connected is no fault of the item's.
    await accessToken();
    let wrote: string | null = text;
    try {
      // From before openbean wrote descriptions, so someone may have typed their own.
      const own = isNew ? (await item(id)).description : undefined;
      if (own && own !== text) wrote = null;
      else {
        const path = `/mediaItems/${id}?updateMask=description`;
        await api(path, { description: text }, CALL_TIMEOUT, "PATCH");
      }
    } catch (err) {
      // Deleted in Google Photos, or refused: asking again won't help until the text changes.
      if (!(err instanceof BackendError) || (err.status !== 400 && err.status !== 404)) throw err;
      console.warn(`Could not describe ${id}:`, err.message);
    }
    await db.run(
      "INSERT OR REPLACE INTO google_descriptions (asset_id, description) VALUES (?, ?)",
      id,
      wrote,
    );
  }

  let syncing: Promise<void> | null = null;
  let changed = false;
  /** One run at a time; a change during it starts the list over. */
  function syncText() {
    changed = true;
    syncing ??= (async () => {
      try {
        while (changed) {
          changed = false;
          if (!(await get("google_refresh_token"))) return;
          for (const { id, isNew, text } of await outdated()) {
            // Queued one by one, so uploads don't wait for the whole list.
            await serial(() => writeDescription(id, text, isNew));
            if (changed) break;
          }
        }
      } catch (err) {
        console.warn("Could not update descriptions:", err instanceof Error ? err.message : err);
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }

  function authorizeUrl(
    redirectUri: string,
    state: string,
    challenge: string,
    extra: Record<string, string>,
  ) {
    return `${endpoints.auth}?${new URLSearchParams({
      client_id: clientId,
      code_challenge: challenge,
      code_challenge_method: "S256",
      redirect_uri: redirectUri,
      response_type: "code",
      state,
      ...extra,
    })}`;
  }

  /** Trades Google's redirect for tokens and who they belong to. */
  async function redeem(callbackUrl: string, verifier: string) {
    const url = new URL(callbackUrl);
    const t = await tokens({
      code: url.searchParams.get("code") ?? "",
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: url.origin + url.pathname,
    });
    // Unverified signature is fine: it came from Google's token endpoint over TLS.
    const claims = decodeJwt(t.id_token ?? "") as {
      sub: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };
    // Invites are matched by email, so an unproven one must not count.
    if (!claims.email || claims.email_verified !== true) {
      throw new BackendError(403, "Google has not verified this email address");
    }
    const identity: Identity = {
      email: claims.email,
      id: claims.sub,
      name: claims.name ?? "",
      picture: claims.picture ?? null,
    };
    return { identity, tokens: t };
  }

  return {
    avatarUrl: async (identity) => identity.picture,

    async check() {
      const email = await get("google_account");
      if (!email) return "Google Photos: not connected yet. Sign in as an admin, open Settings.";
      await accessToken();
      return `Google Photos: connected as ${email}`;
    },

    direct: {
      finish: create,
      async start({ mime, size }, origin) {
        const res = await fetch(`${endpoints.api}/uploads`, {
          headers: {
            Authorization: `Bearer ${await accessToken()}`,
            // Google answers the browser's upload for this origin.
            Origin: origin,
            "X-Goog-Upload-Command": "start",
            "X-Goog-Upload-Content-Type": mime,
            "X-Goog-Upload-Protocol": "resumable",
            "X-Goog-Upload-Raw-Size": String(size),
          },
          method: "POST",
          signal: AbortSignal.timeout(CALL_TIMEOUT),
        });
        const body = await res.text();
        const url = res.headers.get("x-goog-upload-url");
        if (!res.ok || !url) throw errorFrom(res.status, body);
        return url;
      },
    },

    async discard(ids) {
      // Recorded first, so a re-upload takes it back out even if a call below half worked.
      for (const id of ids) {
        await db.run(
          "INSERT OR IGNORE INTO discarded (asset_id, created_at) VALUES (?, ?)",
          id,
          new Date().toISOString(),
        );
      }
      await serial(async () => {
        for (let i = 0; i < ids.length; i += 50) {
          const batch = ids.slice(i, i + 50);
          await addToAlbum(deletedAlbum, batch);
          for (const [title, group] of await byAlbum(batch)) await removeFromAlbum(title, group);
        }
      });
    },

    async fetch(id, kind, method, headers) {
      const video =
        (await db.first<{ type: string }>("SELECT type FROM post_media WHERE asset_id = ?", id))
          ?.type === "video";
      // `-no` leaves the play button off a video's poster frame.
      const suffix = kind === "video" ? "=dv" : SIZES[kind] + (video ? "-no" : "");
      const load = async () =>
        fetch((await baseUrl(id)) + suffix, {
          headers: { ...headers, "Accept-Encoding": "identity" },
          method,
        });
      let res = await load();
      if (res.status === 403) {
        await res.body?.cancel();
        urls.delete(id);
        res = await load();
      }
      if (kind === "video" && headers.range && res.status === 200 && !warnedNoRanges) {
        warnedNoRanges = true;
        console.warn("Google ignored a Range request: videos may not seek, or play on iOS.");
      }
      return res;
    },

    async finishLogin(callbackUrl, _state, verifier) {
      return (await redeem(callbackUrl, verifier)).identity;
    },

    async info(id) {
      const { mediaMetadata: meta } = await item(id, STATUS_TIMEOUT);
      if (meta.video && meta.video.status !== "READY") return null;
      const width = Number(meta.width);
      const height = Number(meta.height);
      if (!width || !height) return null;
      // Google reports neither a video's length nor a checksum.
      return { checksum: null, duration_ms: null, height, width };
    },

    // Google needs no account made for it; openbean's invite is the whole gate.
    async invite() {},

    library: {
      account: async () => (await get("google_account")) ?? null,

      async connect(callbackUrl, verifier) {
        const { identity, tokens: t } = await redeem(callbackUrl, verifier);
        const granted = t.scope?.split(" ") ?? [];
        if (!t.refresh_token || !SCOPES.every((s) => granted.includes(s))) {
          throw new BackendError(400, "Google Photos access was not fully granted");
        }
        const before = await get("google_account_id");
        if (before && before !== identity.id) {
          // Another account can't read what this one holds.
          if (await db.first("SELECT id FROM post_media LIMIT 1")) {
            throw new BackendError(409, "Posts already use a different Google account");
          }
          await db.run("DELETE FROM settings WHERE key LIKE 'google_album:%'");
          await db.run("DELETE FROM discarded");
          await db.run("DELETE FROM google_albums");
          await db.run("DELETE FROM google_descriptions");
        }
        await set("google_refresh_token", t.refresh_token);
        await set("google_account_id", identity.id);
        await set("google_account", identity.email);
        access = null;
        urls.clear();
        void syncText();
      },

      connectUrl: async (redirectUri, state, challenge) =>
        authorizeUrl(redirectUri, state, challenge, {
          access_type: "offline",
          // `consent` is what makes Google hand out a refresh token every time.
          prompt: "consent select_account",
          scope: ["openid", "email", ...SCOPES].join(" "),
        }),
    },

    name: "google",

    startLogin: async (redirectUri, state, challenge) =>
      authorizeUrl(redirectUri, state, challenge, {
        prompt: "select_account",
        scope: "openid email profile",
      }),

    syncText,

    async upload(file) {
      const headers: Record<string, string | number> = {
        Authorization: `Bearer ${await accessToken()}`,
        "Content-Type": "application/octet-stream",
        "X-Goog-Upload-Content-Type": file.mime,
        "X-Goog-Upload-Protocol": "raw",
      };
      if (file.size) headers["Content-Length"] = file.size;
      const uploadToken = await postStream(`${endpoints.api}/uploads`, headers, capped(file));

      return create(uploadToken, file.filename);
    },
  };
}
