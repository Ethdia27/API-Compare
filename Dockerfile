# syntax=docker/dockerfile:1
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# Node.js no longer comes with corepack, so install the version that package.json names.
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm build
# Injected packages are copied instead of linked, which lets "deploy" follow the lockfile.
RUN pnpm --config.inject-workspace-packages=true --filter @apicompare/server --prod --offline deploy /out

FROM node:26-alpine
LABEL org.opencontainers.image.title="APICompare server" \
      org.opencontainers.image.source="https://github.com/Ethdia27/API-Compare" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATABASE_URL=pglite:/data
WORKDIR /app
COPY --from=build /out ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s CMD wget -qO- "http://127.0.0.1:$PORT/healthz" || exit 1
ENTRYPOINT ["node", "bin/apicompare-server.js"]
CMD ["serve"]
