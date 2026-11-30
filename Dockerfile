FROM node:24-bookworm-slim AS pnpm
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable

FROM pnpm AS production-dependencies
RUN pnpm install --prod --frozen-lockfile

FROM pnpm AS build
RUN pnpm install --frozen-lockfile
COPY vite.config.js ./
COPY admin ./admin
COPY shared ./shared
RUN pnpm build

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_PATH=/app/data/content.sqlite
WORKDIR /app
RUN install -d -o node -g node /app/data && touch /app/data/.keep
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY public ./public
USER node
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
