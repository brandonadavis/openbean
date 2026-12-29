import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { app } from "./app.ts";
import { google } from "./backends/google.ts";
import { sqlite } from "./db.ts";
import type { Bindings } from "./types.ts";

const optional = (name: string) => process.env[name]?.trim() || undefined;
const fail = (message: string): never => {
  console.error(`${message}. See packages/server/.env.example.`);
  process.exit(1);
};
const required = (name: string) => optional(name) ?? fail(`${name} is not set`);

const db = sqlite(process.env.SQLITE_PATH ?? "data/openbean.db", "migrations");

if (await db.first("SELECT 1 FROM settings WHERE key = 'backend' AND value = 'immich'")) {
  fail("This database's photos are in Immich, which openbean no longer supports; start a new one");
}

/** Never kept in the database: whoever has it can sign in as anyone. */
const jwtSecret = required("JWT_SECRET");
if (jwtSecret.length < 32) {
  fail("JWT_SECRET must be at least 32 characters, such as from `openssl rand -base64 32`");
}

const env: Bindings = {
  // A trailing slash would make the sign-in callback a URL Google has never heard of.
  APP_ORIGIN: required("APP_ORIGIN").replace(/\/+$/, ""),
  BOOTSTRAP_ADMIN_EMAIL: process.env.BOOTSTRAP_ADMIN_EMAIL,
  backend: google({
    albumName: optional("ALBUM_NAME"),
    clientId: required("GOOGLE_CLIENT_ID"),
    clientSecret: required("GOOGLE_CLIENT_SECRET"),
    db,
  }),
  db,
  JWT_SECRET: jwtSecret,
  MAX_MEDIA_PER_POST: process.env.MAX_MEDIA_PER_POST,
  MAX_UPLOAD_MB: process.env.MAX_UPLOAD_MB,
};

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
