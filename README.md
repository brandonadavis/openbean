# openbean

A private family photo feed: posts with photos and videos, tags for who's in them, a
calendar, comments and likes, and a page of what everyone has been up to. [Google Photos](./docs/google-photos.md) does the heavy lifting — it stores every photo and
video, makes the thumbnails, converts the video and vouches for sign-ins. openbean keeps the
posts in SQLite and is the only thing family members ever see.

- **Posting** goes into one Google account.
- **Media** is only served to people who can see the post it's in.
- **Accounts** are Google sign-ins. Only an invite makes someone a member.

## Layout

| Package           | What it is                                                                    |
| ----------------- | ----------------------------------------------------------------------------- |
| `packages/shared` | Row/response types used by both sides.                                        |
| `packages/server` | Hono API on node + SQLite. `src/backends/` holds everything about Google. |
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

No Google client to hand? `yarn dev:fake` runs the API with a stand-in for Google in place of
`yarn dev:server`. It needs no `.env`, signs you in as an admin, and keeps everything in memory.

## Shipping it

Every push builds `ghcr.io/brandonadavis/openbean`; `:latest` is `main`.
See [DEPLOY.md](./DEPLOY.md).
