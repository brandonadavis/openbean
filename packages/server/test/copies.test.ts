import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { type Backend, BackendError, type Download } from "../src/backends/backend.ts";
import { google } from "../src/backends/google.ts";
import { copies } from "../src/copies.ts";
import { type Db, sqlite } from "../src/db.ts";
import { fakeGoogle } from "./fake-google.ts";

const MINUTE = 60_000;
const dirs: string[] = [];
let dir: string;
let db: Db;
let post: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "openbean-"));
  dirs.push(dir);
  db = sqlite(":memory:", "migrations");
  await db.run(
    "INSERT INTO users (external_id, name, email, created_at) VALUES ('u', 'U', 'u@example.com', '')",
  );
  post = (
    await db.run(
      "INSERT INTO posts (author_id, post_date, created_at) VALUES (1, '2026-01-01', '')",
    )
  ).id;
});
after(() => {
  for (const d of dirs) rmSync(d, { force: true, recursive: true });
});

const add = (asset: string, type = "image") =>
  db.run(
    "INSERT INTO post_media (post_id, asset_id, type, created_at) VALUES (?, ?, ?, '')",
    post,
    asset,
    type,
  );
const row = (asset: string) =>
  db.first<{ path: string | null; attempts: number; trashed_at: string | null; sha256: string }>(
    "SELECT * FROM media_copies WHERE asset_id = ?",
    asset,
  );
const due = () => db.run("UPDATE media_copies SET next_attempt_at = NULL");
const image = (body = "bytes", headers = {}): Download => ({
  response: new Response(body, { headers: { "content-type": "image/jpeg", ...headers } }),
  takenAt: "2025-03-04T05:06:07Z",
});
/** A backend that is nothing but its downloads. */
const serving = (download: (id: string) => Download | null) =>
  ({ download: async (id: string) => download(id) }) as unknown as Backend;

test("saves Google's best version of each photo and video", async (t) => {
  const fake = fakeGoogle();
  const endpoints = await fake.listen();
  t.after(() => fake.close());
  await db.run("INSERT INTO settings VALUES ('google_refresh_token', 'r')");
  const backend = google({ clientId: "id", clientSecret: "s", db, endpoints });
  const worker = copies(db, backend, dir, 0);
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    asked.push(String(input));
    return real(input, init);
  };
  t.after(() => {
    globalThis.fetch = real;
  });
  const created = "2024-12-25T08:00:00Z";
  fake.state.items.set("P", { bytes: Buffer.from("photo"), created, video: false });
  fake.state.items.set("V", { bytes: Buffer.from("video"), video: true });
  await add("P");
  await add("V", "video");

  // Not connected: nothing is tried, so nothing counts as failing.
  await worker.step();
  assert.equal((await worker.status()).failing, 0);
  assert.equal(asked.length, 0);
  await db.run("INSERT INTO settings VALUES ('google_account', 'lib@example.com')");

  fake.state.processing = true;
  await worker.step();
  await worker.step();
  const photo = await row("P");
  assert.match(photo?.path ?? "", /^original\/2024\/2024-12-25_[0-9a-f]{16}\.jpg$/);
  assert.equal(readFileSync(join(dir, photo?.path ?? ""), "utf8"), "photo");
  assert.deepEqual([(await row("V"))?.path, (await row("V"))?.attempts], [null, 0]);

  fake.state.processing = false;
  await due();
  await worker.step();
  const video = await row("V");
  assert.match(video?.path ?? "", /^original\/undated\/undated_[0-9a-f]{16}\.mp4$/);
  assert.deepEqual(
    asked.filter((u) => u.includes("/media/")).map((u) => u.split("/media/")[1]),
    ["P=d", "V=dv"],
  );
  assert.deepEqual(await worker.status(), {
    bytes: 10,
    failing: 0,
    problem: null,
    saved: 2,
    total: 2,
    trashed: 0,
  });
});

test("a deleted photo's copy is kept as trash, until it's posted again", async () => {
  let downloads = 0;
  const worker = copies(
    db,
    serving(() => {
      downloads++;
      return image();
    }),
    dir,
    0,
  );
  await add("A");
  await worker.step();
  const path = join(dir, (await row("A"))?.path ?? "");
  await db.run("DELETE FROM posts WHERE id = ?", post);
  await worker.step();
  assert.ok((await row("A"))?.trashed_at);
  assert.ok(existsSync(path));
  assert.equal((await worker.status()).trashed, 1);

  post = (
    await db.run(
      "INSERT INTO posts (author_id, post_date, created_at) VALUES (1, '2026-01-01', '')",
    )
  ).id;
  await add("A");
  await worker.step();
  assert.equal((await row("A"))?.trashed_at, null);
  assert.equal(downloads, 1);
});

test("a bad download is not saved, and is retried later", async () => {
  const bad = [
    image("short", { "content-length": "99" }),
    image("<html>", { "content-type": "text/html" }),
    { response: new Response("gone", { status: 404 }) },
  ];
  const worker = copies(
    db,
    serving(() => bad.shift() ?? image()),
    dir,
    0,
  );
  await add("A");
  for (let failures = 1; failures <= 3; failures++) {
    await worker.step();
    assert.deepEqual([(await row("A"))?.path, (await row("A"))?.attempts], [null, failures]);
    // Not due yet, so this does nothing.
    if (failures < 3) await worker.step();
    assert.equal(bad.length, 3 - failures);
    await due();
  }
  assert.equal((await worker.status()).failing, 1);
  await worker.step();
  assert.ok((await row("A"))?.path);
  const { failing, problem } = await worker.status();
  assert.deepEqual([failing, problem], [0, null]);
});

test("pauses for the request limit and a full disk without blaming the file", async () => {
  await add("A");
  const limited = copies(
    db,
    serving(() => {
      throw new BackendError(429, "Quota exceeded");
    }),
    dir,
    0,
  );
  assert.equal(await limited.step(), 60 * MINUTE);
  assert.match((await limited.status()).problem ?? "", /limit/);
  const full = copies(
    db,
    serving(() => image()),
    dir,
    Number.MAX_SAFE_INTEGER,
  );
  assert.equal(await full.step(), 60 * MINUTE);
  assert.match((await full.status()).problem ?? "", /full/);
  assert.equal(await row("A"), null);
});

test("a restart fetches lost files again, but not onto an unmounted disk", async () => {
  const backend = serving((id) => image(id));
  await add("A");
  await add("B");
  const first = copies(db, backend, dir, 0);
  await first.step();
  await first.step();
  const path = join(dir, (await row("A"))?.path ?? "");
  writeFileSync(path, "damaged");
  await copies(db, backend, dir, 0).step();
  assert.equal(readFileSync(path, "utf8"), "A");

  rmSync(join(dir, "original"), { recursive: true });
  const unmounted = copies(db, backend, dir, 0);
  await unmounted.step();
  assert.match((await unmounted.status()).problem ?? "", /mounted/);
  assert.ok((await row("A"))?.path);
  assert.equal(existsSync(join(dir, "original")), false);
});
