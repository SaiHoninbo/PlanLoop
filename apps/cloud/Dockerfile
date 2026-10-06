# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS base

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

FROM base AS dependencies

WORKDIR /workspace

# Install from lockfiles before copying source so dependency layers remain
# reusable while the monorepo source changes.
COPY packages/shared-contracts/package.json packages/shared-contracts/package-lock.json packages/shared-contracts/
COPY apps/cloud/package.json apps/cloud/package-lock.json apps/cloud/

RUN npm ci --prefix packages/shared-contracts \
  && npm ci --prefix apps/cloud

FROM dependencies AS build

ARG ZEABUR_GIT_COMMIT_SHA
ARG ZEABUR_GIT_BRANCH
ARG RAILWAY_GIT_COMMIT_SHA
ARG RAILWAY_GIT_BRANCH

WORKDIR /workspace

COPY packages/shared-contracts/ packages/shared-contracts/
COPY apps/cloud/ apps/cloud/

RUN npm --prefix packages/shared-contracts run build \
  && npm --prefix apps/cloud run prisma:generate \
  && npm --prefix apps/cloud run build \
  && ZEABUR_GIT_COMMIT_SHA="${ZEABUR_GIT_COMMIT_SHA:-$RAILWAY_GIT_COMMIT_SHA}" \
    ZEABUR_GIT_BRANCH="${ZEABUR_GIT_BRANCH:-$RAILWAY_GIT_BRANCH}" \
    node /workspace/apps/cloud/dist/writeRuntimeBuildIdentity.js \
  && npm --prefix apps/cloud prune --omit=dev

FROM base AS runtime

WORKDIR /workspace

ENV NODE_ENV=production

COPY --from=build /workspace/packages/shared-contracts/package.json /workspace/packages/shared-contracts/package-lock.json /workspace/packages/shared-contracts/
COPY --from=build /workspace/packages/shared-contracts/dist /workspace/packages/shared-contracts/dist
COPY --from=build /workspace/apps/cloud/package.json /workspace/apps/cloud/package-lock.json /workspace/apps/cloud/
COPY --from=build /workspace/apps/cloud/dist /workspace/apps/cloud/dist
COPY --from=build /workspace/apps/cloud/node_modules /workspace/apps/cloud/node_modules
COPY --from=build /workspace/apps/cloud/prisma /workspace/apps/cloud/prisma

WORKDIR /workspace/apps/cloud

EXPOSE 8080

CMD ["npm", "start"]
