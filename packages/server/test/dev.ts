import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { app } from "../src/app.ts";
import { google } from "../src/backends/google.ts";
import { sqlite } from "../src/db.ts";
import type { Bindings } from "../src/types.ts";
import { fakeGoogle } from "./fake-google.ts";

/**
 * The API on :8787 with a stand-in for Google, for working on openbean without a Google
 * client. Everything is in memory, and whoever signs in is FAKE_EMAIL. Once connected in
 * Settings, it takes photos too.
 */
const email = process.env.FAKE_EMAIL ?? "admin@example.com";
const db = sqlite(":memory:", "migrations");
const env: Bindings = {
  APP_ORIGIN: "http://localhost:8787",
  BOOTSTRAP_ADMIN_EMAIL: email,
  backend: google({
    clientId: "id",
    clientSecret: "secret",
    db,
    endpoints: await fakeGoogle({ email }).listen(),
  }),
  db,
  JWT_SECRET: "only-for-development-on-this-machine",
};
// Signing in lands here. It's the last `yarn build`; `yarn dev` has the live one on :5173.
app.use("/*", serveStatic({ root: "./public" }));
app.get("/*", serveStatic({ path: "./public/index.html" }));
serve({ fetch: (req: Request) => app.fetch(req, env), hostname: "localhost", port: 8787 });
console.log(`openbean on http://localhost:8787 with a fake Google, signing in as ${email}`);
