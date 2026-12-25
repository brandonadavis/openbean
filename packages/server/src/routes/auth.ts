import { createHash, randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { clearSession, issueSession } from "../auth.ts";
import { ImmichError, type LoginResult } from "../immich.ts";
import type { AppEnv, Invite, User } from "../types.ts";
import { now } from "../util.ts";

const LOGIN_COOKIE = "oauth_login";
const CALLBACK = "/api/auth/google/callback";

/**
 * Sign-in is Immich's own Google login, driven from here: Immich builds the Google URL
 * with our callback in it, and we hand it whatever Google sends back. Members therefore
 * have one identity across both apps and never see an Immich page.
 */
export function authRoutes(app: Hono<AppEnv>) {
  app.get("/api/auth/google/login", async (c) => {
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const code = c.req.query("invite");
    try {
      if (code) {
        const invite = await c.env.db.first<Invite>(
          "SELECT * FROM invites WHERE code = ? AND redeemed_at IS NULL AND expires_at > ?",
          code,
          now(),
        );
        if (!invite) return c.redirect("/?error=invite_invalid");
        // Immich turns away accounts it doesn't know, so this has to exist first.
        await c.env.immich.ensureUser(invite.email, invite.name);
      }
      const { url } = await c.env.immich.startLogin(c.env.APP_ORIGIN + CALLBACK, state, challenge);
      setCookie(c, LOGIN_COOKIE, `${state}.${verifier}`, {
        httpOnly: true,
        maxAge: 600,
        path: "/api/auth",
        sameSite: "Lax",
        secure: c.env.APP_ORIGIN.startsWith("https"),
      });
      return c.redirect(url);
    } catch (err) {
      console.error("Could not start sign-in", err);
      return c.redirect("/?error=unavailable");
    }
  });

  app.get(CALLBACK, async (c) => {
    // CSRF: the state must match the cookie set when this flow started.
    const [state, verifier] = (getCookie(c, LOGIN_COOKIE) ?? "").split(".");
    deleteCookie(c, LOGIN_COOKIE, { path: "/api/auth" });
    if (!state || !verifier || state !== c.req.query("state")) {
      return c.redirect("/?error=expired");
    }
    if (!c.req.query("code")) return c.redirect("/?error=cancelled");

    let login: LoginResult;
    try {
      // Rebuilt on APP_ORIGIN because Google compares it with the one the flow started
      // with, and behind a proxy the request's own URL is not that.
      const { search } = new URL(c.req.url);
      login = await c.env.immich.finishLogin(c.env.APP_ORIGIN + CALLBACK + search, state, verifier);
    } catch (err) {
      // 400 is Immich not knowing the account; anything else is a fault.
      if (err instanceof ImmichError && err.status === 400) {
        return c.redirect("/?error=invite_required");
      }
      console.error("Could not finish sign-in", err);
      return c.redirect("/?error=unavailable");
    }
    // It has told us who this is. Media goes through the family key, so an Immich session
    // left open here would be a credential nobody uses.
    await c.env.immich.logout(login.accessToken).catch(() => {});

    const user =
      (await c.env.db.first<User>("SELECT * FROM users WHERE immich_user_id = ?", login.userId)) ??
      (await createUser(c, login));
    if (!user) return c.redirect("/?error=invite_required");
    if (user.role === "disabled") return c.redirect("/?error=account_disabled");

    // Asked for rather than read off the login: on a first sign-in Immich is still
    // reporting the profile from before it copied the Google picture.
    const picture = await c.env.immich.profileImage(login.userId).catch(() => null);
    await picture?.body?.cancel();
    if (picture) {
      await c.env.db.run(
        "UPDATE users SET email = ?, avatar_url = ? WHERE id = ?",
        login.userEmail,
        picture.ok ? `/api/users/${user.id}/avatar` : null,
        user.id,
      );
    }

    await issueSession(c, user.id);
    return c.redirect("/");
  });

  app.post("/api/auth/logout", (c) => {
    clearSession(c);
    return c.json({ ok: true });
  });

  app.get("/api/auth/me", (c) => {
    const user = c.get("user");
    return user ? c.json(user) : c.json({ error: "Unauthorized" }, 401);
  });
}

/**
 * An Immich account alone doesn't make someone a member: that takes a live invite for the
 * address, or being the bootstrap admin. The invite is found by email, not by code, so it
 * still works for someone who opens the link in one browser and signs in from another.
 */
async function createUser(c: Context<AppEnv>, login: LoginResult): Promise<User | null> {
  const db = c.env.db;
  const email = login.userEmail.toLowerCase();
  const isBootstrap = email === c.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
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
    "INSERT INTO users (immich_user_id, name, email, role, created_at) VALUES (?, ?, ?, ?, ?)",
    login.userId,
    login.name || invite?.name || email,
    email,
    isBootstrap ? "admin" : "member",
    now(),
  );
  if (invite) await db.run("UPDATE invites SET redeemed_by = ? WHERE id = ?", id, invite.id);
  return db.first<User>("SELECT * FROM users WHERE id = ?", id);
}
