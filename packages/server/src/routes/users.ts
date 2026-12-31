import type { LibraryView } from "@openbean/shared";
import type { Hono } from "hono";
import { requireAdmin } from "../auth.ts";
import type { AppEnv, User } from "../types.ts";
import { text } from "../util.ts";

export function userRoutes(app: Hono<AppEnv>) {
  /** Where media is stored, and for Google Photos whose library it is. */
  app.get("/api/library", requireAdmin, async (c) => {
    const { library, name } = c.env.backend;
    return c.json({
      account: (await library?.account()) ?? null,
      backend: name,
      copies: (await c.env.copies?.status()) ?? null,
    } satisfies LibraryView);
  });

  app.get("/api/users", async (c) =>
    c.json(
      await c.env.db.all(
        `SELECT id, name, email, avatar_url, role, has_private_feed_access, created_at
         FROM users ORDER BY name`,
      ),
    ),
  );

  app.patch("/api/users/me", async (c) => {
    const me = c.get("user");
    const name = text((await c.req.json<{ name?: string }>()).name, 80);
    if (!name) return c.json({ error: "Invalid name" }, 400);
    await c.env.db.run("UPDATE users SET name = ? WHERE id = ?", name, me.id);
    return c.json(await c.env.db.first<User>("SELECT * FROM users WHERE id = ?", me.id));
  });

  app.patch("/api/users/:id", requireAdmin, async (c) => {
    const body = await c.req.json<{ role?: string; has_private_feed_access?: boolean }>();
    const target = await c.env.db.first<User>(
      "SELECT * FROM users WHERE id = ?",
      c.req.param("id"),
    );
    if (!target) return c.json({ error: "Not found" }, 404);
    if (
      body.role !== undefined &&
      body.role !== "admin" &&
      body.role !== "member" &&
      body.role !== "disabled"
    ) {
      return c.json({ error: "Invalid role" }, 400);
    }
    // Don't let the last admin demote or disable themselves out of the deployment.
    if (
      body.role !== undefined &&
      body.role !== "admin" &&
      target.role === "admin" &&
      (await adminCount(c)) < 2
    ) {
      return c.json({ error: "Cannot demote the last admin" }, 400);
    }
    await c.env.db.run(
      "UPDATE users SET role = ?, has_private_feed_access = ? WHERE id = ?",
      body.role ?? target.role,
      body.has_private_feed_access === undefined
        ? target.has_private_feed_access
        : !!body.has_private_feed_access,
      target.id,
    );
    return c.json(await c.env.db.first<User>("SELECT * FROM users WHERE id = ?", target.id));
  });
}

const adminCount = async (c: { env: AppEnv["Bindings"] }) =>
  (await c.env.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'"))
    ?.n ?? 0;
