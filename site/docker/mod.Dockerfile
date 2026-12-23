# syntax=docker/dockerfile:1

FROM node:24-alpine AS deps
WORKDIR /app
RUN apk add --no-cache libc6-compat openssl
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/mod/package.json packages/mod/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY apps/mod/package.json apps/mod/
RUN npm ci

FROM node:24-alpine AS build
WORKDIR /app
RUN apk add --no-cache libc6-compat openssl
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate --schema packages/db/prisma/schema.prisma
# prisma generate already ran above, so build the TypeScript directly rather
# than going through @bscs/db's build script, which would regenerate it.
RUN npm run build --workspace @bscs/core \
 && npx tsc -b packages/db/tsconfig.json packages/mod/tsconfig.json \
 && npm run build --workspace @bscs/mod-server

FROM node:24-alpine AS runtime
WORKDIR /app
RUN apk add --no-cache libc6-compat openssl
ENV NODE_ENV=production
RUN addgroup -g 1001 -S nodejs && adduser -S mod -u 1001
# A fresh volume mounted here takes this folder's owner, so the server can write to it.
RUN mkdir -p /mod-files /replays && chown 1001:1001 /mod-files /replays

COPY --from=build --chown=mod:nodejs /app/node_modules ./node_modules
COPY --from=build --chown=mod:nodejs /app/packages ./packages
COPY --from=build --chown=mod:nodejs /app/apps/mod ./apps/mod
COPY --from=build --chown=mod:nodejs /app/package.json ./package.json

USER mod
EXPOSE 3003
CMD ["node", "apps/mod/dist/index.js"]
