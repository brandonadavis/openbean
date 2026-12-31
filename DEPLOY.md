# Deploying

openbean is one container behind a reverse proxy. First pick where photos are stored, and
follow that guide:

| | [Immich](./docs/immich.md) | [Google Photos](./docs/google-photos.md) |
| --- | --- | --- |
| Runs on your server | openbean and Immich | openbean only |
| Deleting a post | Photos go to Immich's trash | Photos are collected in an album for you to delete |
| Space used | Your disk | The Google account's storage, and your disk for a copy |

The choice is fixed once there are posts: photo ids from one mean nothing to the other, and
openbean refuses to start if you switch.

## Settings every install needs

| Variable | |
| --- | --- |
| `APP_ORIGIN` | Where browsers reach openbean, such as `https://beans.example.com` |
| `BOOTSTRAP_ADMIN_EMAIL` | Your Google address. It becomes the first admin |

`/data` holds the SQLite database and, with Google Photos, a copy of every photo and video. It has to be writable by the container's `user:`.
[`.env.example`](./packages/server/.env.example) lists the optional settings.

## Traefik

- Attach Traefik to `openbean-net`.
- **Raise the read timeout.** Traefik gives a request 60 seconds to arrive, which cuts off
  long videos on slow connections:

  ```
  --entrypoints.websecure.transport.respondingTimeouts.readTimeout=0s
  ```

- **Keep Cloudflare's proxy off** (grey cloud) for this hostname. On the free and Pro plans
  it refuses request bodies over 100 MB, which is a minute or so of phone video.

## Inviting the family

Sign in as `BOOTSTRAP_ADMIN_EMAIL`. In **Settings** (your picture on the Activity page, on a phone), add the people you want to tag, then
invite the family. Each invite is for one Google address, works once, and lasts a week.

To shut someone out, set them to *Disabled* in openbean's settings. That takes effect at once.

## Upgrades

openbean applies its own migrations when it starts.

## Backups

- openbean: `sqlite3 openbean.db ".backup openbean-backup.db"`. Don't copy the file while it's
  running; recent writes may still be in the `-wal` file beside it. With Google Photos this
  file also holds the token for the photo account, so keep copies private.
- Photos: see the guide for your backend.
