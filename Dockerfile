# syntax=docker/dockerfile:1
#
# Container image for the RCA Accelerator app (Amazon ECS on Fargate). Built by .github/workflows/build-image.yml and
# pushed to Amazon ECR. No secrets are baked in: at runtime ECS passes them as environment variables from
# AWS Secrets Manager (APP_SESSION_SECRET, DATABASE_URL, COGNITO_*, STRIPE_*, ...).
#
# On start the container applies pending database migrations (db/migrations), then starts the server on port 3000.
# Set RUN_MIGRATIONS=false to skip the migration step.

ARG NODE_IMAGE=node:24-bookworm-slim

# ── Dependencies ────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ── Build ───────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build
# The migration runner as one plain JavaScript file, so the runtime image needs no TypeScript tooling.
RUN npx --yes esbuild@0.28.2 scripts/db/migrate.ts --bundle --platform=node --target=node24 --format=cjs \
      --outfile=dist/migrate.cjs --external:pg-native --external:cloudflare:sockets --log-level=warning

# ── Runtime ─────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Amazon RDS certificate bundle: DATABASE_URL uses sslmode=verify-full&sslrootcert=/app/certs/rds-global-bundle.pem
# so the database connection is encrypted and the server's certificate is checked.
# ADD saves downloaded files as owner-only (0600) and --chmod isn't reliably applied to URL sources, so set the
# permissions explicitly: the app runs as "node" and must be able to read the bundle.
ADD https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/certs/rds-global-bundle.pem
RUN chmod 0755 /app/certs && chmod 0644 /app/certs/rds-global-bundle.pem

COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/db/migrations ./db/migrations
COPY --from=build --chown=node:node /app/dist/migrate.cjs ./dist/migrate.cjs
# Local data folders some features write to (lost when a container is replaced; see ASSET_LIFECYCLE_DATA_DIR).
RUN mkdir -p /app/.data && chown node:node /app/.data

USER node
# Fail the build (not the first deploy) if the app user can't read the certificate bundle.
RUN node -e "const p='/app/certs/rds-global-bundle.pem'; if (!require('fs').readFileSync(p, 'utf8').includes('BEGIN CERTIFICATE')) { console.error('Not a certificate bundle: ' + p); process.exit(1); }"
EXPOSE 3000
CMD ["sh", "-c", "if [ \"${RUN_MIGRATIONS:-true}\" = \"true\" ]; then node dist/migrate.cjs; fi && exec node server.js"]
