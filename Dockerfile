# Build context is the repo root — yarn needs the workspace manifests and lockfile.
FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json yarn.lock .yarnrc.yml ./
COPY packages/client/package.json packages/client/
COPY packages/server/package.json packages/server/
COPY packages/shared/package.json packages/shared/
RUN yarn install --immutable
COPY . .
# Vite writes into packages/server/public, which the server serves as the SPA. After
# that only the server's own dependencies are needed, so drop the rest.
RUN yarn build && yarn workspaces focus --production @openbean/server

FROM node:24-alpine
WORKDIR /app/packages/server
COPY --from=build /app/node_modules /app/node_modules
COPY packages/shared /app/packages/shared
COPY packages/server/package.json ./
COPY packages/server/src src
COPY packages/server/migrations migrations
COPY --from=build /app/packages/server/public public

ENV NODE_ENV=production PORT=8787 SQLITE_PATH=/data/openbean.db
RUN mkdir /data && chown node:node /data
VOLUME /data
# Any uid works, as long as it can write to whatever is mounted at /data.
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:$PORT/healthz || exit 1
CMD ["node", "src/server.ts"]
