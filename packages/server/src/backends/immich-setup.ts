import { errorFrom } from "./backend.ts";

/**
 * One-time Immich configuration, so nobody has to click through it:
 *
 *   node src/backends/immich-setup.ts <public-immich-url> [client-id client-secret]
 *
 * Uses IMMICH_API_KEY, and reaches Immich at IMMICH_URL (or the public URL). Safe to run
 * again.
 */
export async function setupImmich(opts: {
  url: string;
  apiKey: string;
  publicUrl: string;
  clientId?: string;
  clientSecret?: string;
}) {
  const base = `${opts.url.replace(/\/+$/, "")}/api`;
  const publicUrl = opts.publicUrl.replace(/\/+$/, "");
  const admin = { "x-api-key": opts.apiKey };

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
}

if (import.meta.main) {
  const [publicUrl, clientId, clientSecret] = process.argv.slice(2);
  const apiKey = process.env.IMMICH_API_KEY;
  if (!apiKey || !publicUrl) {
    console.error(
      "Usage: IMMICH_API_KEY=... immich-setup.ts <public-immich-url> [client-id client-secret]",
    );
    process.exit(1);
  }
  await setupImmich({
    apiKey,
    clientId,
    clientSecret,
    publicUrl,
    url: process.env.IMMICH_URL || publicUrl,
  });
  console.log("Immich is set up.");
}
