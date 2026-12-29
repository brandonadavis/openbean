import { createHash, randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { endSessions, issueSession, requireAdmin } from "../auth.ts";
import { BackendError, type Identity } from "../backends/backend.ts";
import type { AppEnv, Invite, User } from "../types.ts";
import { now } from "../util.ts";

const LOGIN_COOKIE = "oauth_login";
const CALLBACK = "/api/auth/google/callback";

/**
 * Sign-in is Google's, by way of the backend: it builds the URL with our callback in it,
 * and we hand it whatever Google sends back. The same callback serves an admin connecting
 * the storage account, so there is only one redirect URI to register.
 */
export function authRoutes(app: Hono<AppEnv>) {
  /** Sets the CSRF cookie and sends the browser to the URL `build` makes. */
  async function start(
    c: Context<AppEnv>,
    flow: "login" | "connect",
    build: (redirectUri: string, state: string, challenge: string) => Promise<string>,
  ) {
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const url = await build(c.env.APP_ORIGIN + CALLBACK, state, challenge);
    setCookie(c, LOGIN_COOKIE, `${state}.${verifier}.${flow}`, {
      httpOnly: true,
      maxAge: 600,
      path: "/api/auth",
      sameSite: "Lax",
      secure: c.env.APP_ORIGIN.startsWith("https"),
    });
    return c.redirect(url);
  }

  app.get("/api/auth/google/login", async (c) => {
    const code = c.req.query("invite");
    if (code) {
      const invite = await c.env.db.first(
        "SELECT id FROM invites WHERE code = ? AND redeemed_at IS NULL AND expires_at > ?",
        code,
        now(),
      );
      if (!invite) return c.redirect("/?error=invite_invalid");
    }
    return start(c, "login", c.env.backend.startLogin);
  });

  app.get("/api/auth/google/connect", requireAdmin, (c) =>
    start(c, "connect", c.env.backend.library.connectUrl),
  );

  app.get(CALLBACK, async (c) => {
    // CSRF: the state must match the cookie set when this flow started.
    const [state, verifier, flow] = (getCookie(c, LOGIN_COOKIE) ?? "").split(".");
    deleteCookie(c, LOGIN_COOKIE, { path: "/api/auth" });
    const done = flow === "connect" ? "/settings" : "/";
    if (!state || !verifier || state !== c.req.query("state")) {
      return c.redirect(`${done}?error=expired`);
    }
    if (!c.req.query("code")) return c.redirect(`${done}?error=cancelled`);
    // Rebuilt on APP_ORIGIN because Google compares it with the one the flow started
    // with, and behind a proxy the request's own URL is not that.
    const callbackUrl = c.env.APP_ORIGIN + CALLBACK + new URL(c.req.url).search;

    if (flow === "connect") {
      if (c.get("user")?.role !== "admin") return c.json({ error: "Forbidden" }, 403);
      try {
        await c.env.backend.library.connect(callbackUrl, verifier);
      } catch (err) {
        console.error("Could not connect the library", err);
        const reason = err instanceof BackendError ? err.message : "Please try again";
        return c.redirect(`/settings?error=${encodeURIComponent(reason)}`);
      }
      return c.redirect("/settings");
    }

    let identity: Identity;
    try {
      identity = await c.env.backend.finishLogin(callbackUrl, verifier);
    } catch (err) {
      console.error("Could not finish sign-in", err);
      return c.redirect("/?error=unavailable");
    }

    const user =
      (await c.env.db.first<User>("SELECT * FROM users WHERE external_id = ?", identity.id)) ??
      (await createUser(c, identity));
    if (!user) return c.redirect("/?error=invite_required");
    if (user.role === "disabled") return c.redirect("/?error=account_disabled");

    await c.env.db.run(
      "UPDATE users SET email = ?, avatar_url = ? WHERE id = ?",
      identity.email.toLowerCase(),
      identity.picture,
      user.id,
    );

    await issueSession(c, user);
    return c.redirect("/");
  });

  app.post("/api/auth/logout", async (c) => {
    await endSessions(c);
    return c.json({ ok: true });
  });

  app.get("/api/auth/me", (c) => {
    const user = c.get("user");
    return user ? c.json(user) : c.json({ error: "Unauthorized" }, 401);
  });
}

/**
 * A Google account alone doesn't make someone a member: that takes a live invite for the
 * address, or being the bootstrap admin, who is only ever the very first user. The invite is found by email, not by code, so it
 * still works for someone who opens the link in one browser and signs in from another.
 */
async function createUser(c: Context<AppEnv>, identity: Identity): Promise<User | null> {
  const db = c.env.db;
  const email = identity.email.toLowerCase();
  const isBootstrap =
    email === c.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() &&
    !(await db.first("SELECT id FROM users LIMIT 1"));
  // The UPDATE is the claim, so two sign-ins racing on one invite can't both win it.
  const invite = await db.first<Invite>(
    `UPDATE invites SET redeemed_at = ?1 WHERE id = (
       SELECT id FROM invites WHERE email = ?2 AND redeemed_at IS NULL AND expires_at > ?1
       ORDER BY id DESC LIMIT 1
     ) RETURNING *`,
    now(),
    email,
  );
  if (!invite && !isBootstrap) return null;

  const { id } = await db.run(
    "INSERT INTO users (external_id, name, email, role, created_at) VALUES (?, ?, ?, ?, ?)",
    identity.id,
    identity.name || invite?.name || email,
    email,
    isBootstrap ? "admin" : "member",
    now(),
  );
  if (invite) await db.run("UPDATE invites SET redeemed_by = ? WHERE id = ?", id, invite.id);
  return db.first<User>("SELECT * FROM users WHERE id = ?", id);
}
