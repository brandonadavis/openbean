# openbean

A private family photo feed: posts with photos and videos, tags for who's in them, a
calendar, comments and likes, and a page of what everyone has been up to. A backend does the heavy lifting — it stores every photo and
video, makes the thumbnails, converts the video and vouches for sign-ins. openbean keeps the
posts in SQLite and is the only thing family members ever see. Pick one backend:

- [Immich](./docs/immich.md) v4, self-hosted.
- [Google Photos](./docs/google-photos.md), with nothing else to run.

- **Posting** goes straight through openbean into one account.
- **Media** is only served to people who can see the post it's in.
- **Accounts** are Google sign-ins. Only an invite makes someone a member.

## Layout

| Package           | What it is                                                                    |
| ----------------- | ----------------------------------------------------------------------------- |
| `packages/shared` | Row/response types used by both sides.                                        |
| `packages/server` | Hono API on node + SQLite. `src/backends/` holds everything backend-specific. |
| `packages/client` | Vue 3 SPA + PWA. Builds into `packages/server/public`.                        |

## Running it

```sh
mise install
corepack enable          # yarn 4, pinned in package.json
yarn install
cp packages/server/.env.example packages/server/.env

yarn build && yarn start # API + built SPA on :8787
yarn dev:server          # API with --watch, for use alongside…
yarn dev                 # …the Vite dev server on :5173, proxying /api to :8787

yarn test
yarn typecheck
yarn validate            # biome, with fixes
```

No backend to hand? `node packages/server/test/fake-immich.ts` stands in for one on :2283
and signs you in without Google. In `.env`, set `IMMICH_URL=http://localhost:2283`, `IMMICH_API_KEY=api-key`
 and `BOOTSTRAP_ADMIN_EMAIL=admin@example.com`. It keeps
everything in memory, so delete `packages/server/data` when you restart it.

## Shipping it

Every push builds `ghcr.io/brandonadavis/openbean`; `:latest` is `main`.
See [DEPLOY.md](./DEPLOY.md).
