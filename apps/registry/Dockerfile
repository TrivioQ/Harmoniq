# Harmoniq registry. Build from the repository root:
#   docker build -f apps/registry/Dockerfile -t harmoniq/registry .
# The same image runs migrations (see docker/docker-compose.yml, service `migrate`).
# M-2: Node.js 24 LTS, pinned by digest (Dependabot proposes updates).
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
# Prisma's query engine needs OpenSSL on Alpine.
RUN apk add --no-cache openssl && corepack enable
ENV HUSKY=0
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@harmoniq/registry...

FROM base AS runtime
ENV NODE_ENV=production
# INST-28: shown on the admin health page (e.g. --build-arg HARMONIQ_COMMIT=$(git rev-parse HEAD)).
ARG HARMONIQ_VERSION=dev
ARG HARMONIQ_COMMIT=
ENV HARMONIQ_VERSION=$HARMONIQ_VERSION HARMONIQ_COMMIT=$HARMONIQ_COMMIT
COPY --from=build --chown=node:node /repo /repo
USER node
WORKDIR /repo/apps/registry
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:4000/health || exit 1
CMD ["node", "dist/index.js"]
