# syntax=docker/dockerfile:1
#
# Leta aggregator — one image, two entrypoints:
#   API:    node src/server.js            (default CMD)
#   Ingest: node src/ingest.js --once     (Cloud Run Job / ACA Job / k8s CronJob args)
#
# Build from the REPO ROOT (the service imports packages/core by relative path):
#   docker build -f services/aggregator/Dockerfile -t leta-aggregator .
#
# Hardening:
#   - zero npm dependencies: nothing is installed, so there is no node_modules to scan/patch
#   - tests run in the build stage; a failing test fails the build
#   - runtime = distroless (no shell, no package manager), nonroot (uid 65532)
#   - app files are owned by root and not writable by the runtime user, so the container
#     works with readOnlyRootFilesystem / Cloud Run's immutable FS; the app never writes to disk
#   - base images pinned by digest (Dependabot "docker" ecosystem bumps them)
#
# No HEALTHCHECK: distroless has no shell/curl to run one, and Docker HEALTHCHECK is ignored by
# Cloud Run, Container Apps and Kubernetes anyway. Health is probed by the platform instead:
# Cloud Run startup/liveness probes, ACA probes and k8s probes hit GET /healthz and /readyz.

ARG NODE_BUILD_IMAGE=node:24.23.0-alpine3.25@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
ARG NODE_RUNTIME_IMAGE=gcr.io/distroless/nodejs24-debian13:nonroot@sha256:8beef58914f2d015cc01f24e8b004761363b7613163049cb7b751eb475cfe5a7

# ---------------------------------------------------------------- build + test
# checkov:skip=CKV_DOCKER_7:False positive — both FROMs come from the ARGs above, pinned to an explicit version tag AND a sha256 digest.
FROM ${NODE_BUILD_IMAGE} AS build
WORKDIR /src
# Same relative layout as the repo: services/aggregator/src → ../../../packages/core/src
COPY packages/core/package.json packages/core/package.json
COPY packages/core/src packages/core/src
COPY services/aggregator/package.json services/aggregator/package.json
COPY services/aggregator/src services/aggregator/src
COPY services/aggregator/test services/aggregator/test
# Needed only in the build/test stage because test/bootstrap-ops.test.js imports scripts/ops/.
COPY scripts/ops scripts/ops
USER node
WORKDIR /src/services/aggregator
RUN node --test "test/**/*.test.js"
USER root
WORKDIR /src
# Runtime tree: sources only (no tests, no fixtures).
RUN mkdir -p /out/app/packages/core /out/app/services/aggregator \
 && cp -r packages/core/package.json packages/core/src /out/app/packages/core/ \
 && cp -r services/aggregator/package.json services/aggregator/src /out/app/services/aggregator/ \
 && chmod -R a-w,a+rX /out/app

# --------------------------------------------------------------------- runtime
FROM ${NODE_RUNTIME_IMAGE}
ARG VERSION=dev
ARG REVISION=unknown
ARG CREATED=unknown
LABEL org.opencontainers.image.title="leta-aggregator" \
      org.opencontainers.image.description="Leta aggregator: sanctioned job-feed ingest into Firestore + URL import API" \
      org.opencontainers.image.source="https://github.com/Atouba64/leta" \
      org.opencontainers.image.url="https://leta.repair" \
      org.opencontainers.image.vendor="Leta" \
      org.opencontainers.image.licenses="LicenseRef-Proprietary" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}" \
      org.opencontainers.image.base.name="gcr.io/distroless/nodejs24-debian13:nonroot"
COPY --from=build --chown=0:0 /out/app /app
WORKDIR /app/services/aggregator
ENV NODE_ENV=production \
    APP_VERSION=${VERSION} \
    PORT=8080
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/nodejs/bin/node"]
CMD ["src/server.js"]
