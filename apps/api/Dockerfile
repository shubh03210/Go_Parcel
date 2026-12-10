# syntax=docker/dockerfile:1
# API and worker image (architecture §14.2a): one image, two commands.
#   HTTP server: node dist/main.js (default)    Worker: node dist/worker.js
# Build from the repository root: docker build -f apps/api/Dockerfile .
ARG NODE_VERSION=26.13.1

FROM node:${NODE_VERSION}-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN npm install --global --no-fund --no-audit pnpm@12.26.0
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @goparcel/api...
RUN pnpm exec turbo run build --filter @goparcel/api
# Production dependencies only, with workspace packages copied in.
RUN pnpm --filter @goparcel/api deploy --prod /out && cp -r apps/api/dist /out/dist

FROM node:${NODE_VERSION}-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
