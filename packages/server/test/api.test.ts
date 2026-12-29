import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SignJWT } from "jose";
import { app } from "../src/app.ts";
import { immich } from "../src/backends/immich.ts";
import { setupImmich } from "../src/backends/immich-setup.ts";
import { sqlite } from "../src/db.ts";
import type { Bindings, User } from "../src/types.ts";
import { fakeImmich } from "./fake-immich.ts";

const fake = fakeImmich();
const { state } = fake;
const env = {
  APP_ORIGIN: "http://localhost",
  BOOTSTRAP_ADMIN_EMAIL: "Boss@example.com",
  db: sqlite(":memory:", "migrations"),
  JWT_SECRET: "test-secret",
  MAX_UPLOAD_MB: "1",
} as Bindings;

const users: Record<string, User> = {};
const cookies: Record<string, string> = {};

async function seed(name: string, role: "admin" | "member" | "disabled", priv = 0) {
  const { id } = await env.db.run(
    `INSERT INTO users (external_id, name, email, role, has_private_feed_access, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    name,
    name,
    `${name}@example.com`,
    role,
    priv,
    new Date().toISOString(),
  );
  users[name] = (await env.db.first<User>("SELECT * FROM users WHERE id = ?", id)) as User;
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(id))
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  cookies[name] = `session=${token}`;
}

const call = (as: string | null, path: string, init: RequestInit = {}) =>
  app.fetch(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(as ? { cookie: cookies[as] } : {}),
        ...(init.headers ?? {}),
      },
    }),
    env,
  );

// biome-ignore lint/suspicious/noExplicitAny: test assertions poke at loosely typed JSON
const json = async (res: Response): Promise<any> => res.json();

before(async () => {
  env.backend = immich({
    apiKey: "api-key",
    db: env.db,
    url: await fake.listen(),
  });
  await seed("ada", "admin");
  await seed("bob", "member");
  await seed("cid", "member", 1);
});
after(() => fake.close());

/** Every byte value, so a multipart body that mangled anything would show it. */
const bytes = (seed: string, size = 1000) =>
  Buffer.concat([
    Buffer.from(`${seed}\r\n--`),
    Buffer.alloc(size, Buffer.from([...Array(256).keys()])),
  ]);

const newPost = async (as: string, body: object = {}) => {
  const post = await json(
    await call(as, "/api/posts", { body: JSON.stringify(body), method: "POST" }),
  );
  await call(as, `/api/posts/${post.id}/publish`, { method: "POST" });
  return post.id as number;
};

const upload = (
  as: string,
  post: number,
  body: Buffer | ReadableStream,
  name = "a.jpg",
  type = "image/jpeg",
) =>
  call(as, `/api/posts/${post}/media`, {
    body,
    duplex: "half",
    headers: { "content-type": type, "x-filename": encodeURIComponent(name) },
    method: "POST",
  } as RequestInit);

test("unauthenticated requests are rejected", async () => {
  assert.equal((await call(null, "/api/posts")).status, 401);
});

test("draft is hidden until published, then appears in the feed", async () => {
  const post = await json(
    await call("bob", "/api/posts", {
      body: JSON.stringify({ body: "hello", post_date: "2026-09-01" }),
      method: "POST",
    }),
  );
  assert.equal(post.published_at, null);
  assert.equal((await json(await call("ada", "/api/posts"))).posts.length, 0);

  // The author can still read their own draft.
  assert.equal((await call("bob", `/api/posts/${post.id}`)).status, 200);
  assert.equal((await call("cid", `/api/posts/${post.id}`)).status, 404);

  await call("bob", `/api/posts/${post.id}/publish`, { method: "POST" });
  assert.equal((await json(await call("ada", "/api/posts"))).posts.length, 1);
});

test("drafts are listed for their author alone, and marked while uploading", async () => {
  const { id } = await json(await call("bob", "/api/posts", { body: "{}", method: "POST" }));
  const mine = async (as: string) =>
    (await json(await call(as, "/api/drafts"))).find((d: { id: number }) => d.id === id);
  const say = (as: string, active: boolean) =>
    call(as, `/api/posts/${id}/uploading`, { body: JSON.stringify({ active }), method: "PUT" });

  assert.equal((await mine("bob")).uploading, false);
  assert.equal(await mine("ada"), undefined);
  assert.equal((await say("cid", true)).status, 404);
  await say("bob", true);
  assert.equal((await mine("bob")).uploading, true);
  await say("bob", false);
  assert.equal((await mine("bob")).uploading, false);

  await call("bob", `/api/posts/${id}/publish`, { method: "POST" });
  assert.equal(await mine("bob"), undefined);
  await call("bob", `/api/posts/${id}`, { method: "DELETE" });
});

test("private posts are hidden from members without access, but not from their author", async () => {
  const post = await json(
    await call("bob", "/api/posts", {
      body: JSON.stringify({ is_private: true, post_date: "2026-09-02" }),
      method: "POST",
    }),
  );
  await call("bob", `/api/posts/${post.id}/publish`, { method: "POST" });

  const seenBy = async (who: string) =>
    (await json(await call(who, "/api/posts"))).posts.map((p: { id: number }) => p.id);
  assert.ok((await seenBy("bob")).includes(post.id), "author sees own private post");
  assert.ok((await seenBy("cid")).includes(post.id), "granted member sees it");
  assert.ok((await seenBy("ada")).includes(post.id), "admin sees it");

  await seed("dee", "member");
  assert.ok(!(await seenBy("dee")).includes(post.id), "plain member does not");
});

test("members cannot edit others' posts; admins can", async () => {
  const post = await json(
    await call("bob", "/api/posts", { body: JSON.stringify({ body: "mine" }), method: "POST" }),
  );
  assert.equal(
    (
      await call("cid", `/api/posts/${post.id}`, {
        body: JSON.stringify({ body: "yours" }),
        method: "PATCH",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await call("ada", `/api/posts/${post.id}`, {
        body: JSON.stringify({ body: "ours" }),
        method: "PATCH",
      })
    ).status,
    200,
  );
});

test("comment and like counters stay in step", async () => {
  const post = await json(
    await call("bob", "/api/posts", { body: JSON.stringify({ body: "counted" }), method: "POST" }),
  );
  await call("bob", `/api/posts/${post.id}/publish`, { method: "POST" });

  const comment = await json(
    await call("cid", `/api/posts/${post.id}/comments`, {
      body: JSON.stringify({ body: "nice" }),
      method: "POST",
    }),
  );
  await call("ada", `/api/posts/${post.id}/like`, { method: "POST" });
  await call("ada", `/api/posts/${post.id}/like`, { method: "POST" }); // idempotent
  await call("ada", `/api/comments/${comment.id}/like`, { method: "POST" });

  let detail = await json(await call("ada", `/api/posts/${post.id}`));
  assert.equal(detail.like_count, 1);
  assert.equal(detail.comment_count, 1);
  assert.equal(detail.liked_by_me, true);
  assert.equal(detail.comments[0].like_count, 1);
  assert.equal(detail.comments[0].liked_by_me, true);

  await call("ada", `/api/posts/${post.id}/like`, { method: "DELETE" });
  await call("cid", `/api/comments/${comment.id}`, { method: "DELETE" });
  detail = await json(await call("ada", `/api/posts/${post.id}`));
  assert.equal(detail.like_count, 0);
  assert.equal(detail.comment_count, 0);
  assert.equal(detail.comments.length, 0);
});

test("an upload reaches Immich intact and is readable by whoever sees the post", async () => {
  const id = await newPost("bob", { is_private: true });
  const original = bytes("intact");
  const res = await upload("bob", id, original, '../Été "1"\r\n.JPEG');
  assert.equal(res.status, 201);

  const [asset] = [...state.assets.values()].slice(-1);
  assert.deepEqual(asset.bytes, original);
  assert.equal(asset.fields.filename, 'Été "1".jpg');
  assert.equal(asset.fields.visibility, "archive");
  const [album] = state.albums.values();
  assert.ok(album.has(asset.id));
  assert.match(asset.fields.fileCreatedAt, /^\d{4}-.*Z$/);

  const [photo] = (await json(await call("bob", `/api/posts/${id}`))).photos;
  assert.deepEqual([photo.ready, photo.width, photo.type], [true, 1280, "image"]);
  const image = await call("bob", photo.display_url);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), original);
  assert.match(image.headers.get("cache-control") ?? "", /^private,.*immutable/);
  assert.equal(image.headers.get("x-internal"), null);
  const etag = image.headers.get("etag") ?? "";
  const again = await call("bob", photo.display_url, { headers: { "if-none-match": etag } });
  assert.equal(again.status, 304);

  // The media is exactly as private as the post.
  await seed("fay", "member");
  assert.equal((await call("fay", photo.thumb_url)).status, 404);
  assert.equal((await call(null, photo.thumb_url)).status, 401);
  assert.equal((await call("cid", photo.thumb_url)).status, 200);
  assert.equal((await call("bob", `/api/media/${photo.id}/original`)).status, 404);
  assert.equal((await call("bob", `/api/media/${photo.id}/video`)).status, 404);
});

test("Immich takes no direct uploads", async () => {
  const id = await newPost("bob");
  const res = await call("bob", `/api/posts/${id}/media/direct`, {
    body: JSON.stringify({ name: "a.jpg", size: 10, type: "image/jpeg" }),
    method: "POST",
  });
  assert.deepEqual(await json(res), { url: null });
});

test("videos stream in ranges", async () => {
  const id = await newPost("bob");
  const original = bytes("video");
  await upload("bob", id, original, "clip.mov", "video/quicktime");
  const [video] = (await json(await call("bob", `/api/posts/${id}`))).photos;
  assert.deepEqual([video.type, video.duration_ms], ["video", 65_000]);

  const part = await call("bob", video.video_url, { headers: { range: "bytes=10-19" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 10-19/${original.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), original.subarray(10, 20));
  const past = await call("bob", video.video_url, { headers: { range: "bytes=999999-" } });
  assert.equal(past.status, 416);
});

test("media is pending until Immich has processed it, and survives Immich being down", async () => {
  const id = await newPost("bob");
  state.processing = true;
  await upload("bob", id, bytes("slow"));
  const read = async () => (await json(await call("bob", `/api/posts/${id}`))).photos[0];
  assert.deepEqual([(await read()).ready, (await read()).display_url], [false, null]);
  state.processing = false;
  state.down = true;
  assert.equal((await read()).ready, false);
  state.down = false;
  const { display_url, ready } = await read();
  assert.equal(ready, true);

  state.down = true;
  const gone = await call("bob", display_url);
  assert.deepEqual([gone.status, gone.headers.get("cache-control")], [502, "no-store"]);
  assert.equal((await upload("bob", id, bytes("while down"))).status, 502);
  state.down = false;
  assert.equal((await json(await call("bob", `/api/posts/${id}`))).photos.length, 1);
});

test("bad uploads are refused and leave nothing behind", async () => {
  const id = await newPost("bob");
  const assets = state.assets.size;
  assert.equal((await upload("cid", id, bytes("x"))).status, 404);
  assert.equal((await upload("bob", id, bytes("x"), "a.svg", "image/svg+xml")).status, 400);
  assert.equal((await upload("bob", id, bytes("x"), "a.pdf", "application/pdf")).status, 400);

  // A streamed body has no Content-Length, so only counting the bytes catches this one.
  const endless = new ReadableStream({
    pull: (controller) => controller.enqueue(new Uint8Array(100_000)),
  });
  assert.equal((await upload("bob", id, endless)).status, 413);

  const dropped = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(1000));
      controller.error(new Error("connection lost"));
    },
  });
  assert.equal((await upload("bob", id, dropped)).status, 502);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(state.aborted >= 1, "Immich saw the uploads die");
  assert.equal(state.assets.size, assets);
  assert.equal((await json(await call("bob", `/api/posts/${id}`))).photos.length, 0);

  // Desktop browsers send no type for .heic, so the name has to do.
  assert.equal((await upload("bob", id, bytes("heic"), "IMG_1.HEIC", "")).status, 201);
});

test("a photo shared by two posts is trashed with the last of them, and restored on reuse", async () => {
  const [one, two] = [await newPost("bob"), await newPost("bob")];
  const same = bytes("shared");
  await upload("bob", one, same);
  await upload("bob", two, same);
  await upload("bob", two, same); // twice in one post is still one photo
  const asset = [...state.assets.values()].at(-1);
  assert.ok(asset);

  await call("bob", `/api/posts/${one}`, { method: "DELETE" });
  assert.equal(asset.trashed, false);
  const { photos } = await json(await call("bob", `/api/posts/${two}`));
  assert.equal(photos.length, 1);
  await call("bob", `/api/posts/${two}/media/${photos[0].id}`, { method: "DELETE" });
  assert.equal(asset.trashed, true);

  await upload("bob", two, same);
  assert.equal(asset.trashed, false);
});

test("posts are tagged with people and filtered by them", async () => {
  assert.equal(
    (await call("bob", "/api/people", { body: '{"name":"Mia"}', method: "POST" })).status,
    403,
  );
  const add = async (name: string) =>
    call("ada", "/api/people", { body: JSON.stringify({ name }), method: "POST" });
  await add("Mia");
  const [mia, leo] = await json(await add("Leo"));
  assert.equal((await add("mia")).status, 409);

  const both = await newPost("bob", {
    person_ids: [mia.id, leo.id, 9999],
    post_date: "2020-01-01",
  });
  await newPost("bob", { person_ids: [leo.id], post_date: "2020-01-02" });
  const newer = await newPost("bob", { person_ids: [mia.id], post_date: "2020-01-03" });

  const feed = await json(await call("bob", `/api/posts?person=${mia.id}`));
  assert.deepEqual(
    feed.posts.map((p: { id: number }) => p.id),
    [newer, both],
  );
  // Paging through the modal stays inside the filter.
  const detail = await json(await call("bob", `/api/posts/${both}?person=${mia.id}`));
  assert.deepEqual([detail.next_id, detail.people.length], [newer, 2]);

  await call("bob", `/api/posts/${both}`, { body: '{"person_ids":[]}', method: "PATCH" });
  assert.deepEqual((await json(await call("bob", `/api/posts/${both}`))).people, []);
  const order = await json(
    await call("ada", "/api/people/order", {
      body: JSON.stringify({ ids: [leo.id, mia.id] }),
      method: "PUT",
    }),
  );
  assert.equal(order[0].name, "Leo");
  await call("ada", `/api/people/${mia.id}`, { method: "DELETE" });
  assert.equal((await call("bob", `/api/posts/${newer}`)).status, 200);
});

/** Walks the redirects a browser would, and returns where it ends up and as whom. */
async function signIn(email: string, invite = "", tamper = (location: string) => location) {
  const start = await call(null, `/api/auth/google/login${invite && `?invite=${invite}`}`);
  const location = start.headers.get("location") ?? "";
  if (!location.includes("/callback")) return { location };
  const cookie = start.headers.get("set-cookie")?.split(";")[0] ?? "";
  const back = new URL(tamper(location.replace("code=&", `code=${encodeURIComponent(email)}&`)));
  const end = await call(null, back.pathname + back.search, { headers: { cookie } });
  const session = end.headers.getSetCookie().find((c) => c.startsWith("session="));
  const me = session
    ? await json(await call(null, "/api/auth/me", { headers: { cookie: session.split(";")[0] } }))
    : null;
  return { location: end.headers.get("location"), me };
}

const invite = async (email: string) =>
  json(
    await call("ada", "/api/invites", {
      body: JSON.stringify({ email, name: "Gran" }),
      method: "POST",
    }),
  );

test("the bootstrap admin signs in without an invite; nobody else does", async () => {
  state.accounts.set("boss@example.com", { id: "immich-boss", name: "Boss" });
  state.accounts.set("immich-only@example.com", { id: "immich-only", name: "Other" });
  assert.equal((await signIn("boss@example.com")).me.role, "admin");
  assert.equal(state.logouts, 1);
  // Signing in again finds the same member.
  assert.equal((await signIn("boss@example.com")).me.external_id, "immich-boss");

  for (const email of ["immich-only@example.com", "stranger@example.com"]) {
    assert.equal((await signIn(email)).location, "/?error=invite_required");
  }
  const forged = await signIn("boss@example.com", "", (l) => l.replace("state=", "state=x"));
  assert.equal(forged.location, "/?error=expired");
  const cancelled = await signIn("boss@example.com", "", (l) => l.replace("code=", "error="));
  assert.equal(cancelled.location, "/?error=cancelled");
  // Leave ada the only admin, which a later test depends on.
  await env.db.run("UPDATE users SET role = 'member' WHERE external_id = 'immich-boss'");
});

test("an invite creates the Immich account and makes its owner a member, once", async () => {
  const { code } = await invite("Gran@Example.com");
  assert.equal(state.accounts.has("gran@example.com"), false);
  const { me } = await signIn("gran@example.com", code);
  assert.deepEqual([me.name, me.role], ["Gran", "member"]);
  assert.equal((await signIn("gran@example.com", code)).location, "/?error=invite_invalid");

  // Someone else's account doesn't get in on an invite that isn't theirs.
  const other = await invite("uncle@example.com");
  assert.equal(
    (await signIn("immich-only@example.com", other.code)).location,
    "/?error=invite_required",
  );
  await env.db.run("UPDATE invites SET expires_at = '2020-01-01' WHERE id = ?", other.id);
  assert.equal((await signIn("uncle@example.com", other.code)).location, "/?error=invite_invalid");
  assert.equal((await signIn("uncle@example.com")).location, "/?error=invite_required");

  await env.db.run("UPDATE users SET role = 'disabled' WHERE id = ?", me.id);
  assert.equal((await signIn("gran@example.com")).location, "/?error=account_disabled");
  state.down = true;
  assert.equal((await signIn("boss@example.com")).location, "/?error=unavailable");
  state.down = false;
});

test("only admins manage invites and users", async () => {
  assert.equal((await call("bob", "/api/invites", { method: "POST" })).status, 403);
  assert.match((await invite("new@example.com")).code, /^[0-9a-f]{16}$/);
  for (const email of ["nonsense", "bob@example.com"]) {
    assert.ok((await invite(email)).error, `${email} can't be invited`);
  }
  assert.equal(
    (
      await call("bob", `/api/users/${users.cid.id}`, {
        body: JSON.stringify({ role: "admin" }),
        method: "PATCH",
      })
    ).status,
    403,
  );
  const updated = await json(
    await call("ada", `/api/users/${users.cid.id}`, {
      body: JSON.stringify({ role: "admin" }),
      method: "PATCH",
    }),
  );
  assert.equal(updated.role, "admin");
  // ada started as the only admin; demote cid back to member so it stays that way for other tests.
  await call("ada", `/api/users/${users.cid.id}`, {
    body: JSON.stringify({ role: "member" }),
    method: "PATCH",
  });
  assert.equal(
    (
      await call("ada", `/api/users/${users.ada.id}`, {
        body: JSON.stringify({ role: "disabled" }),
        method: "PATCH",
      })
    ).status,
    400,
  );
});

test("disabling a user blocks their access without touching their content", async () => {
  await seed("eve", "member");
  const eve = users.eve;
  const post = await json(
    await call("eve", "/api/posts", { body: JSON.stringify({ body: "bye" }), method: "POST" }),
  );
  const disabled = await json(
    await call("ada", `/api/users/${eve.id}`, {
      body: JSON.stringify({ role: "disabled" }),
      method: "PATCH",
    }),
  );
  assert.equal(disabled.role, "disabled");
  assert.equal((await call("eve", "/api/posts")).status, 401);
  assert.notEqual(await env.db.first("SELECT id FROM posts WHERE id = ?", post.id), null);
});

test("feed pages by cursor", async () => {
  const first = await json(await call("ada", "/api/posts?limit=1"));
  assert.equal(first.posts.length, 1);
  const next = await json(
    await call("ada", `/api/posts?limit=1&cursor=${encodeURIComponent(first.cursor)}`),
  );
  assert.notEqual(next.posts[0].id, first.posts[0].id);
});

test("a file the account already had leaves the album but is never trashed", async () => {
  const mine = bytes("from-my-phone");
  state.assets.set("mine", {
    bytes: mine,
    fields: { filename: "a.jpg" },
    id: "mine",
    trashed: false,
  });
  // Deleted in Immich, to be made again.
  state.albums.clear();
  const id = await newPost("bob");
  assert.equal((await upload("bob", id, mine)).status, 201);
  const [album] = state.albums.values();
  assert.ok(album.has("mine"));

  assert.equal((await call("bob", `/api/posts/${id}`, { method: "DELETE" })).status, 200);
  assert.equal(album.has("mine"), false);
  assert.equal(state.assets.get("mine")?.trashed, false);
});

test("immich-setup configures Immich", async () => {
  const url = fake.url();
  await setupImmich({ apiKey: "api-key", publicUrl: "https://photos.test/", url });
  assert.equal(state.config.oauth.autoRegister, false);
  assert.equal(state.config.server.externalDomain, "https://photos.test");
});

test("activity lists posts, comments and likes, newest first, with likes grouped", async () => {
  const id = await newPost("bob", { body: "old photo", post_date: "2001-01-01" });
  const comment = await json(
    await call("cid", `/api/posts/${id}/comments`, {
      body: JSON.stringify({ body: "so cute" }),
      method: "POST",
    }),
  );
  await call("cid", `/api/posts/${id}/like`, { method: "POST" });
  await call("ada", `/api/posts/${id}/like`, { method: "POST" });
  await call("bob", `/api/comments/${comment.id}/like`, { method: "POST" });
  // Spread out, as it all happens within a millisecond or two here.
  const at = (n: number) => `2099-01-01T00:00:0${n}.000Z`;
  await env.db.run("UPDATE posts SET published_at = ? WHERE id = ?", at(1), id);
  await env.db.run("UPDATE comments SET created_at = ? WHERE id = ?", at(2), comment.id);
  const like = "UPDATE likes SET created_at = ? WHERE likeable_type = ? AND likeable_id = ?";
  await env.db.run(`${like} AND user_id = ?`, at(3), "post", id, users.cid.id);
  await env.db.run(`${like} AND user_id = ?`, at(4), "post", id, users.ada.id);
  await env.db.run(like, at(5), "comment", comment.id);

  const page = await json(await call("ada", "/api/activity?limit=4"));
  assert.deepEqual(
    page.items.map((i: { kind: string; id: number; at: string; actors: { name: string }[] }) => [
      i.kind,
      i.id,
      i.at,
      i.actors.map((a) => a.name),
    ]),
    [
      ["comment_like", comment.id, at(5), ["bob"]],
      ["post_like", id, at(4), ["ada", "cid"]],
      ["comment", comment.id, at(2), ["cid"]],
      ["post", id, at(1), ["bob"]],
    ],
  );
  assert.equal(page.items[0].comment.body, "so cute");
  assert.equal(page.items[0].comment.author.name, "cid");
  assert.deepEqual(
    page.posts.map((p: { id: number; liked_by_me: boolean }) => [p.id, p.liked_by_me]),
    [[id, true]],
  );

  await call("bob", `/api/posts/${id}`, { method: "DELETE" });
  const after = await json(await call("ada", "/api/activity?limit=100"));
  assert.ok(!after.items.some((i: { post_id: number }) => i.post_id === id));
});

test("activity on private posts and drafts stays with those who can see them", async () => {
  await seed("gil", "member");
  const secret = await newPost("bob", { is_private: true });
  const draft = await json(await call("bob", "/api/posts", { body: "{}", method: "POST" }));
  for (const post of [secret, draft.id]) {
    const comment = await json(
      await call("bob", `/api/posts/${post}/comments`, {
        body: JSON.stringify({ body: "hush" }),
        method: "POST",
      }),
    );
    await call("bob", `/api/posts/${post}/like`, { method: "POST" });
    await call("bob", `/api/comments/${comment.id}/like`, { method: "POST" });
  }
  const seenBy = async (who: string, post: number) => {
    const page = await json(await call(who, "/api/activity?limit=100"));
    const items = page.items.filter((i: { post_id: number }) => i.post_id === post).length;
    return [items, page.posts.filter((p: { id: number }) => p.id === post).length];
  };
  for (const who of ["ada", "bob", "cid"]) assert.deepEqual(await seenBy(who, secret), [4, 1]);
  assert.deepEqual(await seenBy("gil", secret), [0, 0]);
  for (const who of ["ada", "bob", "gil"]) assert.deepEqual(await seenBy(who, draft.id), [0, 0]);
});

test("activity pages by cursor without gaps or repeats, even within one instant", async () => {
  await env.db.run("UPDATE comments SET created_at = '2026-01-01T00:00:00.000Z'");
  await env.db.run("UPDATE likes SET created_at = '2026-01-01T00:00:00.000Z'");
  const keys = (page: { items: { kind: string; id: number }[] }) =>
    page.items.map((i) => `${i.kind}:${i.id}`);
  const all = keys(await json(await call("ada", "/api/activity?limit=100")));
  const paged: string[] = [];
  let cursor: string | null = "";
  while (cursor !== null) {
    const query: string = cursor && `&cursor=${encodeURIComponent(cursor)}`;
    const page = await json(await call("ada", `/api/activity?limit=2${query}`));
    paged.push(...keys(page));
    cursor = page.cursor;
  }
  assert.ok(all.length > 4 && all.length < 100);
  assert.deepEqual(paged, all);
  assert.equal((await call("ada", "/api/activity?cursor=nope")).status, 400);
  assert.equal((await call(null, "/api/activity")).status, 401);
});
