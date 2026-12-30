import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * The slice of Google that openbean talks to: the token endpoint, the Library API, and
 * baseUrls. A sign-in `code` is the email signing in.
 */
export function fakeGoogle() {
  const fake = {
    /** albumId -> media item ids */
    albums: new Map<string, Set<string>>(),
    /** When whatever is uploaded next was taken; undefined leaves it out of the answer. */
    created: "2026-05-01T12:00:00Z" as string | undefined,
    /** Refuses changes to descriptions, as when the day's quota is spent. */
    exhausted: false,
    items: new Map<
      string,
      { bytes: Buffer; created?: string; description?: string; video: boolean }
    >(),
    /** Scopes left unticked on the consent screen. */
    partialConsent: false,
    processing: false,
    titles: new Map<string, string>(),
  };
  const uploads = new Map<string, { bytes: Buffer; mime: string }>();
  let url = "";

  const server = createServer(async (req, res) => {
    const at = new URL(req.url ?? "/", url);
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of req) chunks.push(chunk as Buffer);
    } catch {
      return;
    }
    const raw = Buffer.concat(chunks);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (at.pathname === "/token") {
      const form = new URLSearchParams(raw.toString());
      if (form.get("grant_type") === "refresh_token") {
        return send(200, { access_token: "access", expires_in: 3600 });
      }
      const email = form.get("code") ?? "";
      const claims = { email, email_verified: true, name: "G", picture: "https://pic", sub: email };
      const scopes = ["appendonly", "readonly.appcreateddata", "edit.appcreateddata"]
        .slice(fake.partialConsent ? 1 : 0)
        .map((s) => `https://www.googleapis.com/auth/photoslibrary.${s}`);
      return send(200, {
        access_token: "access",
        expires_in: 3600,
        id_token: `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`,
        refresh_token: "refresh",
        scope: scopes.join(" "),
      });
    }

    const media = /^\/media\/([^=]+)=(.+)$/.exec(at.pathname);
    if (media) {
      const item = fake.items.get(media[1]);
      if (!item) return send(404, {});
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
      res.writeHead(range ? 206 : 200, { "Content-Type": "image/jpeg", "X-Suffix": media[2] });
      return res.end(
        range ? item.bytes.subarray(Number(range[1]), Number(range[2]) + 1) : item.bytes,
      );
    }

    // A resumable session takes no token: its URL is the permission.
    const session = /^\/session\/(\w+)$/.exec(at.pathname)?.[1];
    if (session) {
      const upload = uploads.get(session);
      if (!upload) return send(404, {});
      upload.bytes = raw;
      return res.writeHead(200).end(session);
    }

    if (req.headers.authorization !== "Bearer access") return send(401, {});
    if (at.pathname === "/uploads") {
      const token = `token-${uploads.size}`;
      if (req.headers["x-goog-upload-command"] === "start") {
        const mime = String(req.headers["x-goog-upload-content-type"]);
        uploads.set(token.replace("-", "_"), { bytes: raw, mime });
        const session = `${url}/session/${token.replace("-", "_")}`;
        return res.writeHead(200, { "X-Goog-Upload-URL": session }).end();
      }
      uploads.set(token, { bytes: raw, mime: String(req.headers["x-goog-upload-content-type"]) });
      return res.writeHead(200).end(token);
    }
    const body = raw.length ? JSON.parse(raw.toString()) : {};
    if (at.pathname === "/mediaItems:batchCreate") {
      const { uploadToken } = body.newMediaItems[0].simpleMediaItem;
      const upload = uploads.get(uploadToken);
      if (!upload) return send(400, {});
      // Identical bytes are the same media item.
      const id = `AB-${createHash("sha1").update(upload.bytes).digest("hex")}`;
      const { created } = fake;
      fake.items.set(id, {
        ...fake.items.get(id),
        bytes: upload.bytes,
        created,
        video: upload.mime.startsWith("video/"),
      });
      return send(200, {
        newMediaItemResults: [{ mediaItem: { id, mediaMetadata: { creationTime: created } } }],
      });
    }
    if (at.pathname === "/albums") {
      if (req.method === "GET") {
        const albums = [...fake.albums.keys()].map((id) => ({ id, title: fake.titles.get(id) }));
        return send(200, { albums });
      }
      const id = `album-${fake.titles.size}`;
      fake.albums.set(id, new Set());
      fake.titles.set(id, body.album.title);
      return send(200, { id });
    }
    const change = /^\/albums\/([^:]+):batch(Add|Remove)MediaItems$/.exec(at.pathname);
    if (change) {
      const album = fake.albums.get(change[1]);
      if (!album) return send(404, {});
      // All or nothing, like the real one.
      if (change[2] === "Remove" && body.mediaItemIds.some((id: string) => !album.has(id))) {
        return send(400, {});
      }
      for (const id of body.mediaItemIds) album[change[2] === "Add" ? "add" : "delete"](id);
      return send(200, {});
    }
    const id = at.pathname.replace("/mediaItems/", "");
    const item = fake.items.get(id);
    if (!item) return send(404, {});
    if (req.method === "PATCH") {
      if (fake.exhausted) return send(429, {});
      if (at.searchParams.get("updateMask") !== "description") return send(400, {});
      if (body.description.length >= 1000) return send(400, {});
      item.description = body.description;
    }
    return send(200, {
      baseUrl: `${url}/media/${id}`,
      description: item.description,
      mediaMetadata: {
        creationTime: item.created,
        height: "720",
        width: "1280",
        ...(item.video && { video: { status: fake.processing ? "PROCESSING" : "READY" } }),
      },
    });
  });

  return {
    close: () => server.close(),
    listen: () =>
      new Promise<{ api: string; auth: string; token: string }>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
          resolve({ api: url, auth: `${url}/auth`, token: `${url}/token` });
        });
      }),
    state: fake,
  };
}
