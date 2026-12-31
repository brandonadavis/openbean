import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { app } from "./app.ts";
import type { Backend } from "./backends/backend.ts";
import { google } from "./backends/google.ts";
import { immich } from "./backends/immich.ts";
import { copies } from "./copies.ts";
import { sqlite } from "./db.ts";
import type { Bindings } from "./types.ts";

const optional = (name: string) => process.env[name]?.trim() || undefined;
const fail = (message: string): never => {
  console.error(`${message}. See packages/server/.env.example.`);
  process.exit(1);
};
const required = (name: string) => optional(name) ?? fail(`${name} is not set`);

const dbPath = process.env.SQLITE_PATH ?? "data/openbean.db";
const db = sqlite(dbPath, "migrations");

/** Which backend is whichever one is configured. */
function backend(): Backend {
  const albumName = optional("ALBUM_NAME");
  if (optional("IMMICH_URL") && optional("GOOGLE_CLIENT_ID")) {
    return fail("Set IMMICH_URL or GOOGLE_CLIENT_ID, not both");
  }
  if (optional("GOOGLE_CLIENT_ID")) {
    return google({
      albumName,
      clientId: required("GOOGLE_CLIENT_ID"),
      clientSecret: required("GOOGLE_CLIENT_SECRET"),
      db,
    });
  }
  if (!optional("IMMICH_URL")) return fail("Set IMMICH_URL or GOOGLE_CLIENT_ID");
  return immich({
    albumName,
    apiKey: required("IMMICH_API_KEY"),
    db,
    url: required("IMMICH_URL"),
  });
}

/** A value openbean makes up once and keeps. */
async function remembered(key: string, value: string) {
  await db.run("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", key, value);
  const row = await db.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", key);
  return row?.value ?? value;
}

const env: Bindings = {
  // A trailing slash would make the sign-in callback a URL Google has never heard of.
  APP_ORIGIN: required("APP_ORIGIN").replace(/\/+$/, ""),
  BOOTSTRAP_ADMIN_EMAIL: process.env.BOOTSTRAP_ADMIN_EMAIL,
  backend: backend(),
  db,
  JWT_SECRET:
    optional("JWT_SECRET") ??
    (await remembered("jwt_secret", randomBytes(32).toString("base64url"))),
  MAX_MEDIA_PER_POST: process.env.MAX_MEDIA_PER_POST,
  MAX_UPLOAD_MB: process.env.MAX_UPLOAD_MB,
};

const stored = await remembered("backend", env.backend.name);
if (stored !== env.backend.name) {
  fail(`This database belongs to the ${stored} backend; start ${env.backend.name} with a new one`);
}

if (env.backend.download) {
  const dir = optional("MEDIA_DIR") ?? join(dirname(dbPath), "media");
  env.copies = copies(db, env.backend, dir);
  env.copies.start();
  console.log(`Keeping copies of photos and videos in ${dir}`);
}

// SPA assets; the API is mounted on /api so there is no route overlap.
app.use("/*", serveStatic({ root: "./public" }));
app.get("/*", serveStatic({ path: "./public/index.html" }));

const port = Number(process.env.PORT) || 8787;
const server = serve({
  fetch: (req: Request) => app.fetch(req, env),
  port,
  // Node gives a request 5 minutes to arrive, which a long video on hotel wifi won't
  // make. so allow a day.
  serverOptions: { requestTimeout: 24 * 60 * 60 * 1000 },
});
console.log(`openbean listening on :${port}`);

env.backend.check().then(
  (status) => console.log(status),
  (err) => console.warn("The backend is not reachable yet:", err.message),
);

// Docker sends SIGTERM and kills after 10s; PID 1 has no default handler for it.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
