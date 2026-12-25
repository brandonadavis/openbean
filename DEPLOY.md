# Deploying

openbean is one container next to Immich v4, behind Traefik. Below, `beans.example.com`
is openbean and `immich.example.com` is Immich.

## 1. Google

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

## 2. Immich

Install it [the usual way](https://docs.immich.app/install/docker-compose), pinned to v4.
Use **your own Google address** for the first (admin) account. Then:

1. **Administration → Settings → Authentication → OAuth**
   - Issuer URL `https://accounts.google.com`, scope `openid email profile`, and the client
     ID and secret from step 1.
   - **Auto Register: off.** It is on by default, and would give any Google account in the
     world an Immich account.
   - Mobile redirect URI override: `https://immich.example.com/api/oauth/mobile-redirect`.
2. Create a user called **Family**, with a password and no storage quota. It will own every
   photo posted. Nobody signs in as Family day to day, and it should hold nothing else:
   deleting a post moves its photos to Family's trash.
3. Signed in as Family, make an API key with `asset.upload`, `asset.read`, `asset.view`,
   `asset.delete` and `userProfileImage.read`.
4. Signed in as yourself, make an API key with only `adminUser.read` and `adminUser.create`.
   openbean uses it to create accounts for the people you invite.

To browse the family's photos from your own Immich account, turn on partner sharing from
Family to you.

## 3. openbean

Start from [`deploy/openbean.yml`](./deploy/openbean.yml).
[`.env.example`](./packages/server/.env.example) documents every setting.

- `/data` holds the SQLite database, and has to be writable by the container's `user:`.
- openbean and Immich need a network in common. `IMMICH_URL` should be the internal address,
  so uploads don't loop out through the proxy.

## 4. Traefik

- Attach Traefik to `openbean-net`.
- **Raise the read timeout.** Traefik gives a request 60 seconds to arrive, which cuts off
  long videos on slow connections:

  ```
  --entrypoints.websecure.transport.respondingTimeouts.readTimeout=0s
  ```

- **Keep Cloudflare's proxy off** (grey cloud) for this hostname. On the free and Pro plans
  it refuses request bodies over 100 MB, which is a minute or so of phone video.

## 5. First sign-in

Sign in as `BOOTSTRAP_ADMIN_EMAIL`, which must be the address of an account that already
exists in Immich: the admin account from step 2. In **Settings**, add the people you want to
tag, then invite the family. Each invite is for one Google address, works once, and lasts a
week.

To shut someone out, set them to *Disabled* in openbean's settings. That takes effect at once
but leaves their Immich account alone; remove that in Immich if they shouldn't have it either.

## Backups

You need both halves: a post without Immich has no photos, and Immich without openbean has
photos but no posts.

- openbean: `sqlite3 openbean.db ".backup openbean-backup.db"`. Don't copy the file while it's
  running; recent writes may still be in the `-wal` file beside it.
- Immich: its [database and upload folder](https://docs.immich.app/administration/backup-and-restore).
  Restore the database too. Re-importing only the files gives them new ids and orphans every
  post.

## Upgrades

openbean applies its own migrations when it starts. It is written for Immich **v4** and logs a
warning on any other major version, so pin Immich to v4 and read its release notes before
moving past it.
