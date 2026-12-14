FROM node:22-alpine AS production-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 ATTACHMENTS_DIR=/app/data/attachments
RUN apk add --no-cache ffmpeg poppler-utils
COPY package.json ./package.json
COPY --from=production-deps /app/node_modules ./node_modules
COPY dist-api ./dist-api
COPY server/migrations ./server/migrations
COPY server/load-env.mjs ./server/load-env.mjs
COPY server/pending-migrations.mjs ./server/pending-migrations.mjs
RUN chmod -R a+rX /app/server/migrations /app/server/pending-migrations.mjs && mkdir -p /app/data/attachments && chown -R node:node /app/data
USER node
CMD ["node", "dist-api/index.js"]
