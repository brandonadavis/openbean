import type { Hono } from "hono";
import { requireAdmin } from "../auth.ts";
import type { AppEnv, Person } from "../types.ts";
import { now, text } from "../util.ts";

const NAME_MAX = 60;
const LIST = "SELECT id, name, sort_order FROM people ORDER BY sort_order, id";

/** The family list: who a post can be tagged with. Everyone reads it, admins edit it. */
export function peopleRoutes(app: Hono<AppEnv>) {
  const nameTaken = async (c: { env: AppEnv["Bindings"] }, name: string, except = 0) =>
    (await c.env.db.first("SELECT id FROM people WHERE name = ? AND id != ?", name, except)) !==
    null;

  app.get("/api/people", async (c) => c.json(await c.env.db.all<Person>(LIST)));

  app.post("/api/people", requireAdmin, async (c) => {
    const name = text((await c.req.json<{ name?: string }>()).name, NAME_MAX);
    if (!name) return c.json({ error: "Name required" }, 400);
    if (await nameTaken(c, name)) return c.json({ error: `${name} is already listed` }, 409);
    await c.env.db.run(
      `INSERT INTO people (name, sort_order, created_at)
       VALUES (?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM people), ?)`,
      name,
      now(),
    );
    return c.json(await c.env.db.all<Person>(LIST), 201);
  });

  /** The whole list in its new order. */
  app.put("/api/people/order", requireAdmin, async (c) => {
    const { ids } = await c.req.json<{ ids?: unknown }>();
    if (!Array.isArray(ids)) return c.json({ error: "Invalid order" }, 400);
    for (const [i, id] of ids.entries()) {
      await c.env.db.run("UPDATE people SET sort_order = ? WHERE id = ?", i, Number(id) || 0);
    }
    return c.json(await c.env.db.all<Person>(LIST));
  });

  app.patch("/api/people/:id", requireAdmin, async (c) => {
    const id = Number(c.req.param("id"));
    const name = text((await c.req.json<{ name?: string }>()).name, NAME_MAX);
    if (!name) return c.json({ error: "Name required" }, 400);
    if (await nameTaken(c, name, id)) return c.json({ error: `${name} is already listed` }, 409);
    const { changes } = await c.env.db.run("UPDATE people SET name = ? WHERE id = ?", name, id);
    if (!changes) return c.json({ error: "Not found" }, 404);
    return c.json(await c.env.db.all<Person>(LIST));
  });

  /** Takes their tags with them; the posts stay. */
  app.delete("/api/people/:id", requireAdmin, async (c) => {
    const { changes } = await c.env.db.run("DELETE FROM people WHERE id = ?", c.req.param("id"));
    if (!changes) return c.json({ error: "Not found" }, 404);
    return c.json(await c.env.db.all<Person>(LIST));
  });
}
