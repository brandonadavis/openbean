import { randomBytes } from "node:crypto";
import { errorFrom } from "./backend.ts";

/**
 * One-time Immich configuration, so nobody has to click through it:
 *
 *   node src/backends/immich-setup.ts <admin-api-key> <public-immich-url> [client-id client-secret]
 *
 * Reaches Immich at IMMICH_URL (or the public URL), and prints the two lines openbean needs.
 * Safe to run again; each run makes new keys.
 */
const FAMILY_EMAIL = "family@openbean.invalid";

export async function setupImmich(opts: {
  url: string;
  adminKey: string;
  publicUrl: string;
  clientId?: string;
  clientSecret?: string;
}) {
  const base = `${opts.url.replace(/\/+$/, "")}/api`;
  const publicUrl = opts.publicUrl.replace(/\/+$/, "");
  const admin = { "x-api-key": opts.adminKey };

  async function call<T>(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<T> {
    const res = await fetch(base + path, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...headers, "Content-Type": "application/json" },
      method,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`${method} ${path}: ${errorFrom(res.status, text).message}`);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  type Config = { oauth: Record<string, unknown>; server: Record<string, unknown> };
  const config = await call<Config>("GET", "/system-config", admin);
  Object.assign(config.oauth, {
    // On by default, and would give any Google account an Immich account.
    autoRegister: false,
    mobileOverrideEnabled: true,
    mobileRedirectUri: `${publicUrl}/api/oauth/mobile-redirect`,
    ...(opts.clientId && {
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      enabled: true,
      issuerUrl: "https://accounts.google.com",
      scope: "openid email profile",
    }),
  });
  if (!config.oauth.enabled) {
    throw new Error("Immich has no Google sign-in yet: pass the client id and secret too");
  }
  config.server.externalDomain = publicUrl;
  await call("PUT", "/system-config", admin, config);

  // Nobody keeps this password: it is only for making the key below.
  const password = randomBytes(24).toString("base64url");
  const users = await call<{ id: string; email: string }[]>("GET", "/admin/users", admin);
  const family = users.find((u) => u.email === FAMILY_EMAIL);
  if (family) await call("PUT", `/admin/users/${family.id}`, admin, { password });
  else {
    await call("POST", "/admin/users", admin, {
      email: FAMILY_EMAIL,
      name: "Family",
      password,
      quotaSizeInBytes: null,
      shouldChangePassword: false,
    });
  }
  const { accessToken } = await call<{ accessToken: string }>(
    "POST",
    "/auth/login",
    {},
    { email: FAMILY_EMAIL, password },
  );
  const bearer = { Authorization: `Bearer ${accessToken}` };
  const familyKey = await call<{ secret: string }>("POST", "/api-keys", bearer, {
    name: "openbean family",
    permissions: [
      "asset.upload",
      "asset.read",
      "asset.view",
      "asset.delete",
      "userProfileImage.read",
    ],
  });
  await call("POST", "/auth/logout", bearer);
  const adminKey = await call<{ secret: string }>("POST", "/api-keys", admin, {
    name: "openbean admin",
    permissions: ["adminUser.read", "adminUser.create"],
  });
  return { IMMICH_ADMIN_KEY: adminKey.secret, IMMICH_FAMILY_KEY: familyKey.secret };
}

if (import.meta.main) {
  const [adminKey, publicUrl, clientId, clientSecret] = process.argv.slice(2);
  if (!adminKey || !publicUrl) {
    console.error(
      "Usage: immich-setup.ts <admin-api-key> <public-immich-url> [client-id client-secret]",
    );
    process.exit(1);
  }
  const keys = await setupImmich({
    adminKey,
    clientId,
    clientSecret,
    publicUrl,
    url: process.env.IMMICH_URL || publicUrl,
  });
  for (const [name, value] of Object.entries(keys)) console.log(`${name}=${value}`);
}
