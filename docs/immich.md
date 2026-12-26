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

In Immich, signed in with an **admin** account, create an API key with **all** permissions
(*Account Settings → API Keys*). Set it as openbean's `IMMICH_API_KEY`. That account holds
every photo posted.

If Immich doesn't already sign in with Google the way openbean needs, run this once:

```bash
docker compose run --rm openbean node src/backends/immich-setup.ts \
  https://immich.example.com <client-id> <client-secret>
```

It turns on Google sign-in and turns **off** auto-registration (which would give any Google
account an Immich account). Leave off the client ID and secret if Google sign-in is already
on. Then start openbean:

```bash
docker compose up -d openbean
```

## Sharing the photos

The first upload creates an album called **openbean** (set `ALBUM_NAME` to change it). Share it in Immich with whoever
should see the photos there. Note that this shows them everything posted, private posts
included.

Uploads are archived, so they show in the album but not in your timeline.

## Good to know

- Deleting a post moves its photos to the account's trash. A file that was already in your
  library when it was posted only leaves the album. If your phone backs a photo up *after*
  you post it, Immich counts that as the same file, so deleting the post trashes it too.
- Disabling someone in openbean leaves their Immich account alone.
- openbean is written for Immich **v4** and logs a warning on any other major version.
- **Backups:** Immich's [database and upload folder](https://docs.immich.app/administration/backup-and-restore),
  as well as openbean's database. Restore Immich's database too: re-importing only the files
  gives them new ids and orphans every post.
