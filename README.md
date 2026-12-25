# openbean

A private family photo feed: posts with photos and videos, tags for who's in them, a
calendar, comments and likes. [Immich](https://immich.app) v4 does the heavy lifting —
it stores every photo and video, makes the thumbnails, converts the video and signs
people in with Google. openbean keeps the posts in SQLite and is the only thing family
members ever see.

- **Posting** goes straight through openbean into one shared Immich account.
- **Media** is only served to people who can see the post it's in.
- **Accounts** are Immich accounts, so there is one identity across both apps. An invite
  link creates one; an Immich account without an invite gets nobody in.

## Layout

| Package           | What it is                                                                    |
| ----------------- | ----------------------------------------------------------------------------- |
| `packages/shared` | Row/response types used by both sides.                                        |
| `packages/server` | Hono API on node + SQLite. `src/immich.ts` is the only file that knows Immich. |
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

No Immich to hand? `node packages/server/test/fake-immich.ts` stands in for one on :2283
and signs you in without Google. In `.env`, set `IMMICH_FAMILY_KEY=family-key`,
`IMMICH_ADMIN_KEY=admin-key` and `BOOTSTRAP_ADMIN_EMAIL=admin@example.com`. It keeps
everything in memory, so delete `packages/server/data` when you restart it.

## Shipping it

Every push builds `ghcr.io/brandonadavis/openbean`; `:latest` is `main`.
See [DEPLOY.md](./DEPLOY.md).
