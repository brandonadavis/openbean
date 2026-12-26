# Immich backend

Immich v4 stores the photos and signs people in. Below, `beans.example.com` is openbean and
`immich.example.com` is Immich. See [DEPLOY.md](../DEPLOY.md) for what every install needs.

## 1. Immich

Install it [the usual way](https://docs.immich.app/install/docker-compose), pinned to v4.
Use **your own Google address** for the first (admin) account.

## 2. Google

In Google Cloud → **APIs & Services → Credentials**, create an OAuth client of type *Web
application* with these redirect URIs:

```
https://beans.example.com/api/auth/google/callback
https://immich.example.com/auth/login
https://immich.example.com/user-settings
https://immich.example.com/api/oauth/mobile-redirect
```

If the consent screen is still in *Testing*, Google only lets in the addresses listed there.
Publish it, or add each family member.

## 3. openbean

Start from [`deploy/openbean.yml`](../deploy/openbean.yml). openbean and Immich need a network
in common. `IMMICH_URL` should be the internal address, so uploads don't loop out through the
proxy.

In Immich, signed in as yourself, create an API key with **all** permissions
(*Account Settings → API Keys*). Then run:

```bash
docker compose run --rm openbean node src/backends/immich-setup.ts \
  <that-key> https://immich.example.com <client-id> <client-secret>
```

Leave off the client ID and secret if Immich already signs in with Google. It turns on Google
sign-in, turns **off** auto-registration (which would give any Google account an Immich
account), creates a **Family** user that will own every photo, and prints two lines:

```
IMMICH_ADMIN_KEY=...
IMMICH_FAMILY_KEY=...
```

Put them in openbean's environment, delete the all-permissions key, and start openbean:

```bash
docker compose up -d openbean
```

## Good to know

- Nobody signs in as Family day to day, and it should hold nothing else: deleting a post moves
  its photos to Family's trash. To browse them from your own account, turn on partner sharing
  from Family to you (reset Family's password under *Users* to sign in as it).
- Disabling someone in openbean leaves their Immich account alone.
- openbean is written for Immich **v4** and logs a warning on any other major version.
- **Backups:** Immich's [database and upload folder](https://docs.immich.app/administration/backup-and-restore),
  as well as openbean's database. Restore Immich's database too: re-importing only the files
  gives them new ids and orphans every post.
