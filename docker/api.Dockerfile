FROM node:22-alpine AS production-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 ATTACHMENTS_DIR=/app/data/attachments
RUN apk add --no-cache ffmpeg poppler-utils libreoffice font-noto font-liberation && fc-cache -f
COPY package.json ./package.json
COPY --from=production-deps /app/node_modules ./node_modules
COPY dist-api ./dist-api
COPY server/migrations ./server/migrations
COPY server/load-env.mjs ./server/load-env.mjs
COPY server/pending-migrations.mjs ./server/pending-migrations.mjs
COPY server/migration-history.mjs ./server/migration-history.mjs
RUN chmod -R a+rX /app/server/migrations /app/server/*.mjs && mkdir -p /app/data/attachments && chown -R node:node /app/data
USER node
CMD ["node", "dist-api/index.js"]

# Exercise the migration audit using the exact runtime filesystem and dependencies.
# This stage is a build dependency of the published image, but its test files are
# not included in the runtime image.
FROM runtime AS migration-check
WORKDIR /app
COPY --chown=node:node tests/migration-history.test.mjs ./tests/migration-history.test.mjs
RUN node --check server/pending-migrations.mjs \
    && node --test tests/migration-history.test.mjs \
    && node server/pending-migrations.mjs --check-bundle \
    && touch /tmp/migration-check-passed

FROM runtime AS final
COPY --from=migration-check /tmp/migration-check-passed /tmp/migration-check-passed
