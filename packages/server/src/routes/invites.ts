import type { Hono } from "hono";
import { requireAdmin } from "../auth.ts";
import type { AppEnv } from "../types.ts";
import { email, now, randomCode, text } from "../util.ts";

const INVITE_DAYS = 7;

export function inviteRoutes(app: Hono<AppEnv>) {
  app.post("/api/invites", requireAdmin, async (c) => {
    const body = await c.req.json<{ email?: string; name?: string }>();
    const address = email(body.email);
    const name = text(body.name, 80);
    if (!address || !name) return c.json({ error: "A name and a Google email are required" }, 400);
    if (await c.env.db.first("SELECT id FROM users WHERE lower(email) = ?", address)) {
      return c.json({ error: `${address} is already a member` }, 409);
    }
    const { id } = await c.env.db.run(
      `INSERT INTO invites (code, email, name, created_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      randomCode(),
      address,
      name,
      c.get("user").id,
      new Date(Date.now() + INVITE_DAYS * 86400_000).toISOString(),
      now(),
    );
    return c.json(await c.env.db.first("SELECT * FROM invites WHERE id = ?", id), 201);
  });

  app.get("/api/invites", requireAdmin, async (c) =>
    c.json(
      await c.env.db.all(
        `SELECT i.*, u.name AS redeemed_by_name
         FROM invites i LEFT JOIN users u ON u.id = i.redeemed_by
         ORDER BY i.id DESC`,
      ),
    ),
  );

  app.delete("/api/invites/:id", requireAdmin, async (c) => {
    const { changes } = await c.env.db.run(
      "DELETE FROM invites WHERE id = ? AND redeemed_at IS NULL",
      c.req.param("id"),
    );
    return changes ? c.json({ ok: true }) : c.json({ error: "Not found or already redeemed" }, 404);
  });
}
