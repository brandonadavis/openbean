import { randomUUID } from "node:crypto";
import type { Db } from "../db.ts";
import {
  type Backend,
  BackendError,
  capped,
  errorFrom,
  type MediaKind,
  postStream,
  UnknownAccountError,
  type Upload,
} from "./backend.ts";

/**
 * Every call openbean makes to Immich, and the only file (with immich-setup.ts) that knows
 * its API. Written against v4.0.1, using only endpoints its OpenAPI spec marks Stable.
 */

/** `apiKey` belongs to an admin: invites create accounts. */
export type ImmichConfig = {
  url: string;
  apiKey: string;
  db: Db;
  /** Everything uploaded goes in this album, to be shared with other Immich users. */
  albumName?: string;
};
type Asset = {
  thumbhash: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  checksum: string;
};

const CALL_TIMEOUT = 15_000;
/** A page of posts waits on this, so a struggling Immich must not hold the feed up. */
const STATUS_TIMEOUT = 2_000;

const MEDIA_PATHS = {
  preview: "thumbnail?size=preview",
  thumb: "thumbnail?size=thumbnail",
  video: "video/playback",
} as const satisfies Record<MediaKind, string>;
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
  yield* capped(file);
  yield Buffer.from(`\r\n--${boundary}--\r\n`);
}

export function immich({ url, apiKey, db, albumName = "openbean" }: ImmichConfig): Backend {
  const base = `${url.replace(/\/+$/, "")}/api`;
  const auth = { "x-api-key": apiKey };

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
    if (!res.ok) throw errorFrom(res.status, body);
    return (body ? JSON.parse(body) : undefined) as T;
  }

  const profileImage = (userId: string) =>
    fetch(`${base}/users/${userId}/profile-image`, {
      headers: auth,
      signal: AbortSignal.timeout(CALL_TIMEOUT),
    });

  /** Undoes `discard`. A no-op for assets that aren't in the trash. */
  const restore = (ids: string[]) =>
    call("POST", "/trash/restore/assets", { body: { ids }, headers: auth });

  const albumKey = `immich_album:${albumName}`;

  /** The account's album of that name, made if there isn't one. */
  async function findOrCreateAlbum() {
    const found = await call<{ id: string; albumName: string }[]>(
      "GET",
      `/albums?${new URLSearchParams({ isOwned: "true", name: albumName })}`,
      { headers: auth },
    );
    const { id } =
      found.find((a) => a.albumName === albumName) ??
      (await call<{ id: string }>("POST", "/albums", { body: { albumName }, headers: auth }));
    await db.run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", albumKey, id);
    return id;
  }

  /** Shared by concurrent uploads, so only one album gets made. */
  let creating: Promise<string> | null = null;
  async function album(fresh = false) {
    const known = await db.first<{ value: string }>(
      "SELECT value FROM settings WHERE key = ?",
      albumKey,
    );
    if (known && !fresh) return known.value;
    creating ??= findOrCreateAlbum().finally(() => {
      creating = null;
    });
    return creating;
  }

  async function addToAlbum(id: string) {
    const add = async (albumId: string) => {
      const [result] = await call<{ success: boolean; error?: string }[]>(
        "PUT",
        `/albums/${albumId}/assets`,
        { body: { ids: [id] }, headers: auth },
      );
      if (!result?.success && result?.error !== "duplicate") {
        throw new BackendError(502, `Immich did not add ${id} to the album: ${result?.error}`);
      }
    };
    try {
      await add(await album());
    } catch (err) {
      // The album was deleted in Immich: make another.
      if (!(err instanceof BackendError) || (err.status !== 400 && err.status !== 404)) throw err;
      await add(await album(true));
    }
  }

  return {
    avatar: profileImage,

    // Asked for rather than read off the login: on a first sign-in Immich is still
    // reporting the profile from before it copied the Google picture.
    async avatarUrl(identity, userId) {
      const picture = await profileImage(identity.id).catch(() => null);
      await picture?.body?.cancel();
      if (!picture) return undefined;
      return picture.ok ? `/api/users/${userId}/avatar` : null;
    },

    async check() {
      const { major, minor, patch } = await call<{ major: number; minor: number; patch: number }>(
        "GET",
        "/server/version",
        { timeout: STATUS_TIMEOUT },
      );
      const note = major === 4 ? "" : " — openbean was written for v4; expect breakage";
      return `Immich v${major}.${minor}.${patch}${note}`;
    },

    /**
     * What openbean uploaded goes to Immich's trash, where it stays recoverable (`force`
     * would delete the file). A file the account already had only leaves the album.
     */
    async discard(ids) {
      const ours: string[] = [];
      const theirs: string[] = [];
      for (const id of ids) {
        const uploaded = await db.first("SELECT 1 FROM uploaded WHERE asset_id = ?", id);
        (uploaded ? ours : theirs).push(id);
      }
      if (ours.length) {
        await call("DELETE", "/assets", { body: { force: false, ids: ours }, headers: auth });
      }
      if (theirs.length) {
        await call("DELETE", `/albums/${await album()}/assets`, {
          body: { ids: theirs },
          headers: auth,
        });
      }
    },

    /**
     * `identity` because fetch would otherwise decompress the body and leave a
     * Content-Length and ranges that no longer describe it.
     */
    fetch: (id, kind, method, headers) =>
      fetch(`${base}/assets/${id}/${MEDIA_PATHS[kind]}`, {
        headers: { ...headers, ...auth, "Accept-Encoding": "identity" },
        method,
      }),

    /** Trades Google's redirect for an Immich user. */
    async finishLogin(url, state, codeVerifier) {
      let login: { accessToken: string; userId: string; userEmail: string; name: string };
      try {
        login = await call("POST", "/oauth/callback", {
          body: { codeVerifier, state, url },
          timeout: 30_000,
        });
      } catch (err) {
        // 400 is Immich not knowing the account.
        if (err instanceof BackendError && err.status === 400) throw new UnknownAccountError();
        throw err;
      }
      // It has told us who this is. Media goes through the API key, so an Immich session
      // left open here would be a credential nobody uses.
      await call("POST", "/auth/logout", {
        headers: { Authorization: `Bearer ${login.accessToken}` },
      }).catch(() => {});
      return { email: login.userEmail, id: login.userId, name: login.name };
    },

    async info(id) {
      const asset = await call<Asset>("GET", `/assets/${id}`, {
        headers: auth,
        timeout: STATUS_TIMEOUT,
      });
      // The thumbhash lands with the thumbnails, the size in an update of its own.
      if (!asset.thumbhash || !asset.width || !asset.height) return null;
      const { checksum, duration, height, width } = asset;
      return { checksum, duration_ms: duration, height, width };
    },

    /** Creates the account an invited address will sign in to, unless it already has one. */
    async invite(email, name) {
      const users = await call<{ email: string }[]>("GET", "/admin/users", { headers: auth });
      if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) return;
      // No password: Immich allows that while OAuth is on, and links the account to the
      // Google identity with this email the first time it signs in.
      await call("POST", "/admin/users", { body: { email, name }, headers: auth });
    },

    name: "immich",

    async startLogin(redirectUri, state, codeChallenge) {
      const { url } = await call<{ url: string }>("POST", "/oauth/authorize", {
        body: { codeChallenge, redirectUri, state },
      });
      return url;
    },

    async upload(file) {
      const boundary = `openbean-${randomUUID()}`;
      const fields = {
        fileCreatedAt: file.modifiedAt,
        fileModifiedAt: file.modifiedAt,
        // Its extension is what Immich decides the file type from.
        filename: file.filename,
        // Out of the account's timeline; albums still show it.
        visibility: "archive",
      };
      const uploaded = JSON.parse(
        await postStream(
          `${base}/assets`,
          { ...auth, "Content-Type": `multipart/form-data; boundary=${boundary}` },
          multipart(boundary, fields, file),
        ),
      ) as { id: string; status: "created" | "duplicate" };
      // The copy Immich already had may be one a deleted post left in the trash, and
      // would vanish from this post when the trash empties.
      if (uploaded.status === "duplicate") await restore([uploaded.id]);
      // Recorded before anything else can fail, or a retry would take it for the
      // account's own file.
      else await db.run("INSERT OR IGNORE INTO uploaded (asset_id) VALUES (?)", uploaded.id);
      await addToAlbum(uploaded.id);
      return { id: uploaded.id };
    },
  };
}
