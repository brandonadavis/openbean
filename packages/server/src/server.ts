import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { app } from "./app.ts";
import { sqlite } from "./db.ts";
import { immich } from "./immich.ts";
import type { Bindings } from "./types.ts";

const required = (name: string) => {
  const value = process.env[name]?.trim();
  if (value) return value;
  console.error(`${name} is not set. See packages/server/.env.example.`);
  process.exit(1);
};

const env: Bindings = {
  // A trailing slash would make the sign-in callback a URL Google has never heard of.
  APP_ORIGIN: required("APP_ORIGIN").replace(/\/+$/, ""),
  BOOTSTRAP_ADMIN_EMAIL: process.env.BOOTSTRAP_ADMIN_EMAIL,
  db: sqlite(process.env.SQLITE_PATH ?? "data/openbean.db", "migrations"),
  immich: immich({
    adminKey: required("IMMICH_ADMIN_KEY"),
    familyKey: required("IMMICH_FAMILY_KEY"),
    url: required("IMMICH_URL"),
  }),
  JWT_SECRET: required("JWT_SECRET"),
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
  // make. Immich allows a day, so match it.
  serverOptions: { requestTimeout: 24 * 60 * 60 * 1000 },
});
console.log(`openbean listening on :${port}`);

env.immich.version().then(
  ({ major, minor, patch }) => {
    console.log(`Immich v${major}.${minor}.${patch}`);
    if (major !== 4) console.warn("openbean was written for Immich v4; expect breakage.");
  },
  (err) => console.warn("Immich is not reachable yet:", err.message),
);

// Docker sends SIGTERM and kills after 10s; PID 1 has no default handler for it.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
