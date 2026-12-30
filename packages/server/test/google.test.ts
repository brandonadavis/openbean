import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { app } from "../src/app.ts";
import { google } from "../src/backends/google.ts";
import { sqlite } from "../src/db.ts";
import type { Bindings } from "../src/types.ts";
import { fakeGoogle } from "./fake-google.ts";

const fake = fakeGoogle();
const { state } = fake;
const env = {
  APP_ORIGIN: "http://localhost",
  BOOTSTRAP_ADMIN_EMAIL: "boss@example.com",
  db: sqlite(":memory:", "migrations"),
  JWT_SECRET: "test-secret",
} as Bindings;

before(async () => {
  env.backend = google({
    clientId: "id",
    clientSecret: "secret",
    db: env.db,
    endpoints: await fake.listen(),
  });
});
after(() => fake.close());

const call = (path: string, cookie = "", init: RequestInit = {}) =>
  app.fetch(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: { cookie, ...(init.headers ?? {}) },
    }),
    env,
  );

// biome-ignore lint/suspicious/noExplicitAny: test assertions poke at loosely typed JSON
const json = async (res: Response): Promise<any> => res.json();

/** Follows a flow through "Google", which answers with `email` as the code. */
async function through(path: string, email: string, cookie = "") {
  const start = await call(path, cookie);
  const to = new URL(start.headers.get("location") ?? "");
  const flow = start.headers.get("set-cookie")?.split(";")[0] ?? "";
  const end = await call(
    `/api/auth/google/callback?code=${email}&state=${to.searchParams.get("state")}`,
    [cookie, flow].filter(Boolean).join("; "),
  );
  const session = end.headers.getSetCookie().find((c) => c.startsWith("session="));
  return { cookie: session?.split(";")[0] ?? "", location: end.headers.get("location"), to };
}

const inAlbum = (title: string) =>
  [...state.albums].flatMap(([id, ids]) => (state.titles.get(id) === title ? [...ids] : []));

test("sign in, connect, post, delete and repost", async () => {
  const stranger = await through("/api/auth/google/login", "who@example.com");
  assert.equal(stranger.location, "/?error=invite_required");
  const { cookie, to } = await through("/api/auth/google/login", "boss@example.com");
  assert.equal(to.searchParams.get("scope"), "openid email profile");
  assert.equal((await json(await call("/api/auth/me", cookie))).avatar_url, "https://pic");

  const post = await json(await call("/api/posts", cookie, { body: "{}", method: "POST" }));
  const upload = (name: string, type: string) =>
    call(`/api/posts/${post.id}/media`, cookie, {
      body: `bytes of ${name}`,
      headers: { "content-type": type, "x-filename": name },
      method: "POST",
    });
  const early = await upload("a.jpg", "image/jpeg");
  assert.match((await json(early)).error, /isn't connected/);

  assert.equal((await call("/api/auth/google/connect")).status, 403);
  state.partialConsent = true;
  const partial = await through("/api/auth/google/connect", "lib@example.com", cookie);
  assert.match(partial.location ?? "", /^\/settings\?error=/);
  state.partialConsent = false;
  const connected = await through("/api/auth/google/connect", "lib@example.com", cookie);
  assert.equal(connected.location, "/settings");
  assert.equal(connected.to.searchParams.get("access_type"), "offline");
  assert.deepEqual(await json(await call("/api/library", cookie)), {
    account: "lib@example.com",
    backend: "google",
  });

  state.processing = true;
  assert.equal((await upload("a.jpg", "image/jpeg")).status, 201);
  assert.equal((await upload("b.mp4", "video/mp4")).status, 201);
  const read = async () => (await json(await call(`/api/posts/${post.id}`, cookie))).photos;
  assert.deepEqual(
    (await read()).map((p: { ready: boolean }) => p.ready),
    [true, false],
  );
  state.processing = false;
  const [photo, video] = await read();
  assert.equal(video.ready, true);

  const thumb = await call(photo.thumb_url, cookie);
  assert.equal(await thumb.text(), "bytes of a.jpg");
  const part = await call(video.video_url, cookie, { headers: { range: "bytes=0-4" } });
  assert.deepEqual([part.status, await part.text()], [206, "bytes"]);

  // The browser sends the bytes to Google itself, then says what it got back.
  const send = (path: string, body: object) =>
    call(`/api/posts/${post.id}/media/${path}`, cookie, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  const meta = { name: "direct.jpg", type: "image/jpeg" };
  const { url } = await json(await send("direct", { ...meta, size: 6 }));
  const token = await (await fetch(url, { body: "direct", method: "POST" })).text();
  assert.equal((await send("direct/finish", { ...meta, order: 2, token })).status, 201);
  const added = (await read())[2];
  assert.equal(await (await call(added.thumb_url, cookie)).text(), "direct");
  assert.equal((await send("direct", { ...meta, size: 3e12 })).status, 413);
  await call(`/api/posts/${post.id}/media/${added.id}`, cookie, { method: "DELETE" });
  // Cleared out, so the counts below are only about what follows.
  for (const [id, ids] of state.albums) {
    if (state.titles.get(id) === "openbean – deleted") ids.clear();
  }

  // Someone else's account can't take over a library that posts depend on.
  const other = await through("/api/auth/google/connect", "other@example.com", cookie);
  assert.match(other.location ?? "", /different%20Google%20account/);

  const remove = () =>
    call(`/api/posts/${post.id}/media/${photo.id}`, cookie, { method: "DELETE" });
  await remove();
  const deleted = () => inAlbum("openbean – deleted");
  assert.equal(inAlbum("openbean 2026").length, 1);
  assert.equal(deleted().length, 1);
  await upload("a.jpg", "image/jpeg");
  assert.equal(inAlbum("openbean 2026").length, 2);
  assert.equal(deleted().length, 0);

  // Deleting the album while clearing out is fine: another is made.
  state.albums.clear();
  await call(`/api/posts/${post.id}`, cookie, { method: "DELETE" });
  assert.equal(deleted().length, 2);

  // A new database finds the album already there, rather than making a second.
  const again = await json(await call("/api/posts", cookie, { body: "{}", method: "POST" }));
  for (const name of ["c.jpg", "d.jpg"]) {
    await env.db.run("DELETE FROM settings WHERE key LIKE 'google_album:%'");
    const res = await call(`/api/posts/${again.id}/media`, cookie, {
      body: name,
      headers: { "content-type": "image/jpeg", "x-filename": name },
      method: "POST",
    });
    assert.equal(res.status, 201);
  }
  assert.equal(inAlbum("openbean 2026").length, 2);

  // One photo already taken out by hand doesn't keep the other in.
  for (const [id, ids] of state.albums) {
    if (state.titles.get(id) === "openbean 2026") ids.delete([...ids][0]);
  }
  await call(`/api/posts/${again.id}`, cookie, { method: "DELETE" });
  assert.equal(inAlbum("openbean 2026").length, 0);
  assert.equal(deleted().length, 4);
});

test("each photo goes in the album for the year it was taken", async () => {
  const { cookie } = await through("/api/auth/google/login", "boss@example.com");
  // Posted in one year, taken in others.
  const post = await json(
    await call("/api/posts", cookie, { body: '{"post_date":"2026-01-02"}', method: "POST" }),
  );
  const upload = async (name: string, created: string | undefined) => {
    state.created = created;
    const res = await call(`/api/posts/${post.id}/media`, cookie, {
      body: name,
      headers: { "content-type": "image/jpeg", "x-filename": name },
      method: "POST",
    });
    assert.equal(res.status, 201);
  };
  state.albums.clear();
  await env.db.run("DELETE FROM settings WHERE key LIKE 'google_album:%'");
  await upload("old.jpg", "2019-07-04T10:00:00Z");
  await upload("older.jpg", "2018-07-04T10:00:00Z");
  await upload("undated.jpg", undefined);
  assert.equal(inAlbum("openbean 2019").length, 1);
  assert.equal(inAlbum("openbean 2018").length, 1);
  assert.equal(inAlbum(`openbean ${new Date().getUTCFullYear()}`).length, 1);
  assert.equal(inAlbum("openbean").length, 0);

  // One from before there was an album a year is still in the single one.
  const [legacy] = inAlbum("openbean 2018");
  await env.db.run("DELETE FROM google_albums WHERE asset_id = ?", legacy);
  state.albums.set("single", new Set([legacy]));
  state.titles.set("single", "openbean");

  await call(`/api/posts/${post.id}`, cookie, { method: "DELETE" });
  assert.equal(inAlbum("openbean").length, 0);
  assert.equal(inAlbum("openbean 2019").length, 0);
  assert.equal(inAlbum("openbean – deleted").length, 3);
});

test("a published post's text is its media's description", async () => {
  const { cookie } = await through("/api/auth/google/login", "boss@example.com");
  const sync = () => env.backend.syncText?.();
  const send = (path: string, method: string, body: object = {}) =>
    call(path, cookie, { body: JSON.stringify(body), method });
  const create = async (body: string) =>
    (await json(await send("/api/posts", "POST", { body }))).id;
  const upload = async (post: number, name: string) => {
    const res = await call(`/api/posts/${post}/media`, cookie, {
      body: name,
      headers: { "content-type": "image/jpeg", "x-filename": name },
      method: "POST",
    });
    assert.equal(res.status, 201);
  };
  const item = (name: string) => {
    const found = [...state.items.values()].find((i) => i.bytes.toString() === name);
    assert.ok(found);
    return found;
  };

  const first = await create("At the beach");
  await upload(first, "beach.jpg");
  await sync();
  assert.equal(item("beach.jpg").description, undefined, "drafts are not written");
  await send(`/api/posts/${first}/publish`, "POST");
  await sync();
  assert.equal(item("beach.jpg").description, "At the beach");

  // Added to a post that's already out.
  await upload(first, "sand.jpg");
  await sync();
  assert.equal(item("sand.jpg").description, "At the beach");

  // Shared by two posts, then by one again.
  const second = await create("Look back");
  await upload(second, "beach.jpg");
  await send(`/api/posts/${second}/publish`, "POST");
  await sync();
  assert.equal(item("beach.jpg").description, "At the beach\n\nLook back");
  await send(`/api/posts/${second}`, "DELETE");
  await sync();
  assert.equal(item("beach.jpg").description, "At the beach");

  // What fails is caught up with later.
  state.exhausted = true;
  await send(`/api/posts/${first}`, "PATCH", { body: `${"x".repeat(997)}😀 and more` });
  await sync();
  assert.equal(item("beach.jpg").description, "At the beach");
  state.exhausted = false;
  await sync();
  assert.equal(item("beach.jpg").description, `${"x".repeat(997)}…`);

  await send(`/api/posts/${first}`, "PATCH", { body: "" });
  await sync();
  assert.equal(item("beach.jpg").description, "");

  // From before descriptions: filled in, unless someone wrote one by hand.
  await env.db.run("DELETE FROM google_descriptions");
  item("sand.jpg").description = "By hand";
  for (const text of ["Old post", "Old post, edited"]) {
    await send(`/api/posts/${first}`, "PATCH", { body: text });
    await sync();
    assert.equal(item("beach.jpg").description, text);
    assert.equal(item("sand.jpg").description, "By hand");
  }
});
