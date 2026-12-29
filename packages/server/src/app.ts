import { Hono } from "hono";
import { session } from "./auth.ts";
import { limitBody, sameOrigin } from "./guards.ts";
import { activityRoutes } from "./routes/activity.ts";
import { authRoutes } from "./routes/auth.ts";
import { commentRoutes } from "./routes/comments.ts";
import { inviteRoutes } from "./routes/invites.ts";
import { likeRoutes } from "./routes/likes.ts";
import { mediaRoutes } from "./routes/media.ts";
import { peopleRoutes } from "./routes/people.ts";
import { postRoutes } from "./routes/posts.ts";
import { userRoutes } from "./routes/users.ts";
import type { AppEnv } from "./types.ts";

/**
 * Everything lives under /api so the SPA can own /posts, /calendar and friends.
 * `session` 401s any /api route outside /api/auth/.
 */
export const app = new Hono<AppEnv>();

/** For the container's health check. About openbean only — Google being down isn't fatal. */
app.get("/healthz", async (c) => {
  await c.env.db.first("SELECT 1");
  return c.text("ok");
});

app.use("/api/*", sameOrigin, session, limitBody);

authRoutes(app);
inviteRoutes(app);
userRoutes(app);
peopleRoutes(app);
postRoutes(app);
mediaRoutes(app);
commentRoutes(app);
likeRoutes(app);
activityRoutes(app);

// Without this an unknown API path would fall through to the SPA and answer 200 with HTML.
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  if (err instanceof SyntaxError) return c.json({ error: "Invalid JSON body" }, 400);
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});
