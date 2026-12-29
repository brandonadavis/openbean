import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "./types.ts";

/** Far more than any post, comment or list of ids comes to. */
const MAX_BODY = 1024 * 1024;

/**
 * Refuses writes sent by any page but our own. SameSite cookies alone don't: they still go
 * along with requests from other subdomains. Browsers put an Origin on every write.
 */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const reads = c.req.method === "GET" || c.req.method === "HEAD";
  return reads || c.req.header("origin") === new URL(c.env.APP_ORIGIN).origin
    ? next()
    : c.json({ error: "Request came from another site" }, 403);
};

const limited = bodyLimit({
  maxSize: MAX_BODY,
  onError: (c) => c.json({ error: "Request is too large" }, 413),
});

/** Everything but a photo or video is held in memory. Those are streamed, to a limit of their own. */
export const limitBody: MiddlewareHandler<AppEnv> = (c, next) =>
  c.req.method === "POST" && /^\/api\/posts\/[^/]+\/media$/.test(c.req.path)
    ? next()
    : limited(c, next);
