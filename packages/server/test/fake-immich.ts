import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * The slice of Immich v4 that openbean talks to, in memory, with the behaviours that
 * matter: dedupe by checksum, duplicates coming back out of the trash untouched, a 400 for
 * accounts it doesn't know, and thumbnails that take a while.
 *
 * `node test/fake-immich.ts` runs it standalone on :2283, for working on openbean without
 * an Immich or a Google client: "Google" then signs you in as FAKE_EMAIL straight away.
 */
export type FakeAsset = {
  id: string;
  bytes: Buffer;
  fields: Record<string, string>;
  trashed: boolean;
};

const POSTER = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
  <rect width="100%" height="100%" fill="#467"/></svg>`;
const VIDEO = /\.(mp4|mov|m4v|webm|3gp)$/i;

export function fakeImmich(opts: { settleMs?: number; email?: string } = {}) {
  const fake = {
    /** Uploads whose connection died before the body finished. */
    aborted: 0,
    /** By email. The callback's `code` is the email signing in. */
    accounts: new Map<string, { id: string; name: string }>(),
    albumNames: new Map<string, string>(),
    /** Album id to the ids of the assets in it. */
    albums: new Map<string, Set<string>>(),
    assets: new Map<string, FakeAsset>(),
    config: {
      oauth: { autoRegister: true, enabled: true } as Record<string, unknown>,
      server: {} as Record<string, unknown>,
    },
    /** Makes every call answer 500. */
    down: false,
    logouts: 0,
    /** Holds every asset at "no thumbnails yet". */
    processing: false,
  };
  const born = new Map<string, number>();
  const verifiers = new Map<string, string>();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://immich");
    const route = `${req.method} ${url.pathname.replace(/^\/api/, "")}`;
    const send = (status: number, body?: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };

    const chunks: Buffer[] = [];
    try {
      for await (const chunk of req) chunks.push(chunk as Buffer);
    } catch {
      fake.aborted += 1;
      return;
    }
    const raw = Buffer.concat(chunks);
    const json = () => JSON.parse(raw.toString("utf8"));

    if (fake.down) return send(500, { message: "Internal server error" });
    if (route === "GET /server/version") return send(200, { major: 4, minor: 0, patch: 1 });

    if (route === "POST /oauth/authorize") {
      const { codeChallenge, redirectUri, state } = json();
      verifiers.set(state, codeChallenge);
      const code = encodeURIComponent(opts.email ?? "");
      return send(201, { url: `${redirectUri}?code=${code}&state=${state}` });
    }
    if (route === "POST /oauth/callback") {
      const { codeVerifier, state, url: callback } = json();
      const challenge = createHash("sha256").update(codeVerifier).digest("base64url");
      if (verifiers.get(state) !== challenge) return send(500, { message: "bad PKCE" });
      const email = new URL(callback).searchParams.get("code") ?? "";
      const account = fake.accounts.get(email.toLowerCase());
      if (!account) return send(400, { message: "OAuth authentication failed" });
      return send(201, {
        accessToken: "token",
        name: account.name,
        userEmail: email,
        userId: account.id,
      });
    }
    if (route === "POST /auth/logout") {
      fake.logouts += 1;
      return send(200, { successful: true });
    }

    if (req.headers["x-api-key"] !== "api-key") return send(401, { message: "Invalid API key" });
    if (route === "GET /system-config") return send(200, fake.config);
    if (route === "PUT /system-config") {
      fake.config = json();
      return send(200, fake.config);
    }
    if (url.pathname === "/api/admin/users") {
      if (req.method === "GET") {
        return send(
          200,
          [...fake.accounts].map(([email, a]) => ({ email, ...a })),
        );
      }
      const { email, name } = json();
      if (fake.accounts.has(email)) return send(400, { message: "Email is not available" });
      fake.accounts.set(email, { id: randomUUID(), name });
      return send(201, {});
    }

    if (route === "GET /albums") {
      return send(
        200,
        [...fake.albums.keys()]
          .map((id) => ({ albumName: fake.albumNames.get(id), id }))
          .filter((a) => a.albumName === url.searchParams.get("name")),
      );
    }
    if (route === "POST /albums") {
      const id = randomUUID();
      fake.albums.set(id, new Set());
      fake.albumNames.set(id, json().albumName);
      return send(201, { id });
    }
    const albumId = /^\/api\/albums\/([^/]+)\/assets$/.exec(url.pathname)?.[1];
    if (albumId) {
      const album = fake.albums.get(albumId);
      if (!album) return send(400, { message: "Not found or no albumAsset.create access" });
      const results = (json().ids as string[]).map((id) => {
        if (req.method === "DELETE") return { id, success: album.delete(id) };
        if (album.has(id)) return { error: "duplicate", id, success: false };
        album.add(id);
        return { id, success: true };
      });
      return send(200, results);
    }

    if (route === "POST /assets") {
      const boundary = /boundary=(.+)$/.exec(req.headers["content-type"] ?? "")?.[1];
      const fields: Record<string, string> = {};
      let bytes = Buffer.alloc(0);
      // latin1 keeps one character per byte, so offsets into the string index the buffer.
      let at = 0;
      for (const part of raw.toString("latin1").split(`--${boundary}`)) {
        const start = at;
        at += part.length + `--${boundary}`.length;
        const head = part.indexOf("\r\n\r\n");
        const name = /name="(\w+)"/.exec(part.slice(0, head))?.[1];
        if (!name) continue;
        const value = raw.subarray(start + head + 4, start + part.length - 2);
        if (name === "assetData") {
          if (!fields.filename) return send(400, { message: "filename must come first" });
          bytes = Buffer.from(value);
        } else fields[name] = value.toString("utf8");
      }
      const sum = createHash("sha1").update(bytes).digest("base64");
      for (const asset of fake.assets.values()) {
        if (createHash("sha1").update(asset.bytes).digest("base64") === sum) {
          return send(200, { id: asset.id, status: "duplicate" });
        }
      }
      const id = randomUUID();
      fake.assets.set(id, { bytes, fields, id, trashed: false });
      born.set(id, Date.now());
      return send(201, { id, status: "created" });
    }
    if (route === "DELETE /assets" || route === "POST /trash/restore/assets") {
      for (const id of json().ids) {
        const asset = fake.assets.get(id);
        if (asset) asset.trashed = req.method === "DELETE";
      }
      return req.method === "DELETE" ? send(204) : send(200, { count: 1 });
    }

    const [, id, rest] = /^\/api\/assets\/([^/]+)\/?(.*)$/.exec(url.pathname) ?? [];
    const asset = fake.assets.get(id ?? "");
    if (!asset) return send(400, { message: "Not found or no asset.read access" });
    const isVideo = VIDEO.test(asset.fields.filename);
    if (rest === "") {
      const ready = !fake.processing && Date.now() - (born.get(id) ?? 0) >= (opts.settleMs ?? 0);
      return send(200, {
        checksum: createHash("sha1").update(asset.bytes).digest("base64"),
        duration: isVideo ? 65_000 : null,
        height: ready ? 720 : null,
        thumbhash: ready ? "abc" : null,
        width: ready ? 1280 : null,
      });
    }

    const etag = `"${id}-${rest}"`;
    if (req.headers["if-none-match"] === etag) return res.writeHead(304, { ETag: etag }).end();
    const poster = isVideo && rest === "thumbnail";
    const file = poster ? Buffer.from(POSTER) : asset.bytes;
    const headers = {
      "Accept-Ranges": "bytes",
      "Content-Type": poster ? "image/svg+xml" : isVideo ? "video/mp4" : "image/jpeg",
      ETag: etag,
      "X-Internal": "not for clients",
    };
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    if (!range) {
      return res.writeHead(200, { ...headers, "Content-Length": file.length }).end(file);
    }
    const from = Number(range[1]);
    const to = range[2] ? Math.min(Number(range[2]), file.length - 1) : file.length - 1;
    if (from >= file.length) {
      return res.writeHead(416, { "Content-Range": `bytes */${file.length}` }).end();
    }
    res.writeHead(206, {
      ...headers,
      "Content-Length": to - from + 1,
      "Content-Range": `bytes ${from}-${to}/${file.length}`,
    });
    res.end(file.subarray(from, to + 1));
  });

  return {
    close: () => server.close(),
    listen: (port = 0) =>
      new Promise<string>((resolve) => {
        server.listen(port, "127.0.0.1", () =>
          resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
        );
      }),
    state: fake,
    url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
}

if (import.meta.main) {
  const email = (process.env.FAKE_EMAIL ?? "admin@example.com").toLowerCase();
  const fake = fakeImmich({ email, settleMs: 5_000 });
  fake.state.accounts.set(email, { id: "fake-user", name: "Fake User" });
  console.log(`Fake Immich on ${await fake.listen(2283)}, signing in as ${email}`);
}
